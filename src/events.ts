import amqp from "amqplib";
import type { ConsumeMessage } from "amqplib";
import { z } from "zod";
import type { Config } from "./config.js";
import { withTransaction, type Pool } from "./db/pool.js";

/**
 * Consumer of the user.deleted event (GDPR erasure). Same exchange, routing key and envelope
 * as the shared @partyhub/events library: { id, type, occurredAt, version, data }.
 */
const envelopeSchema = z
  .object({
    id: z.string().min(1),
    type: z.string().min(1),
    data: z.record(z.unknown()),
  })
  .passthrough();

export type ProcessResult = "processed" | "duplicate" | "ignored";

/** Deletes everything this service holds about a user. Safe to run twice. */
export async function eraseUser(pool: Pool, eventId: string, userId: string): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const first = await client.query(
      "INSERT INTO processed_events (event_id, event_type) VALUES ($1, 'user.deleted') ON CONFLICT DO NOTHING",
      [eventId],
    );
    if ((first.rowCount ?? 0) === 0) return false;
    await client.query("DELETE FROM packs WHERE owner_id = $1", [userId]); // questions, shares, reports cascade
    await client.query("DELETE FROM pack_shares WHERE user_id = $1", [userId]);
    await client.query("UPDATE reports SET reporter_id = NULL WHERE reporter_id = $1", [userId]);
    await client.query("UPDATE moderation_log SET moderator_id = NULL WHERE moderator_id = $1", [userId]);
    return true;
  });
}

/** Throws on a malformed message so the caller rejects it to the dead-letter queue. */
export async function processMessage(pool: Pool, raw: Buffer | string): Promise<ProcessResult> {
  let json: unknown;
  try {
    json = JSON.parse(raw.toString());
  } catch {
    throw new Error("message is not valid JSON");
  }
  const envelope = envelopeSchema.parse(json);
  if (envelope.type !== "user.deleted") return "ignored";
  const userId = [envelope.data.userId, envelope.data.id, envelope.data.sub].find(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  if (!userId) throw new Error("user.deleted without a userId");
  return (await eraseUser(pool, envelope.id, userId)) ? "processed" : "duplicate";
}

interface ChannelLike {
  ack(message: ConsumeMessage): void;
  nack(message: ConsumeMessage, allUpTo?: boolean, requeue?: boolean): void;
}

/** Ack when handled, send to the dead-letter queue when the message is broken, retry on database errors. */
export async function handleDelivery(pool: Pool, channel: ChannelLike, message: ConsumeMessage | null): Promise<void> {
  if (!message) return;
  try {
    const result = await processMessage(pool, message.content);
    channel.ack(message);
    if (result === "processed") log("info", "user data erased");
  } catch (err) {
    const permanent = err instanceof SyntaxError || err instanceof z.ZodError || /^(message is not|user\.deleted without)/.test((err as Error).message);
    log("error", permanent ? "rejected message" : "could not process message, will retry", { error: (err as Error).message });
    channel.nack(message, false, !permanent);
  }
}

export interface Consumer {
  close(): Promise<void>;
}

export async function startConsumer(config: Config, pool: Pool): Promise<Consumer | null> {
  if (!config.rabbitmqUrl) {
    log("warn", "RABBITMQ_URL not set: user.deleted events will not be consumed");
    return null;
  }
  const connection = await amqp.connect(config.rabbitmqUrl, {
    recovery: {
      waitForConnect: false,
      setup: async (model: amqp.ChannelModel) => {
        // The platform's definitions.json normally creates the queue. If it is missing, create the same shape.
        const probe = await model.createChannel();
        probe.on("error", () => undefined);
        const exists = await probe.checkQueue(config.userDeletedQueue).then(
          () => true,
          () => false,
        );
        await probe.close().catch(() => undefined);

        const channel = await model.createChannel();
        await channel.assertExchange(config.eventsExchange, "topic", { durable: true });
        if (!exists) {
          await channel.assertExchange("partyhub.dlx", "topic", { durable: true });
          await channel.assertQueue(config.userDeletedQueue, {
            durable: true,
            arguments: { "x-dead-letter-exchange": "partyhub.dlx", "x-dead-letter-routing-key": "dead.user.deleted" },
          });
        }
        await channel.bindQueue(config.userDeletedQueue, config.eventsExchange, "user.deleted");
        await channel.prefetch(10);
        await channel.consume(config.userDeletedQueue, (msg: ConsumeMessage | null) => void handleDelivery(pool, channel, msg));
        log("info", "consuming user.deleted", { queue: config.userDeletedQueue });
      },
    },
  });
  connection.on("disconnect", (err) => log("warn", "RabbitMQ disconnected, reconnecting", { error: err.message }));
  connection.on("error", (err) => log("error", "RabbitMQ error", { error: err.message }));
  return { close: () => connection.close() };
}

function log(level: string, msg: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ level, service: "content-service", msg, ...extra }));
}
