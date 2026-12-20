import type { ConsumeMessage } from "amqplib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { eraseUser, handleDelivery, processMessage } from "../src/events.js";
import { connectTestDb, resetDb } from "./db.js";
import { ISSUER, call, getKey, packBody, tokens, users } from "./helpers.js";

const pool = await connectTestDb();

const envelope = (data: object, overrides: object = {}) =>
  JSON.stringify({ id: crypto.randomUUID(), type: "user.deleted", occurredAt: new Date().toISOString(), version: 1, data, ...overrides });

describe.skipIf(!pool)("user.deleted (GDPR erasure)", () => {
  const app = createApp({ pool: pool!, issuer: ISSUER, getKey, writeLimits: { createPacks: 1000, reports: 1000 } });
  let alice: string, bob: string, carol: string, mod: string;
  beforeAll(async () => {
    [alice, bob, carol, mod] = await Promise.all([tokens.alice(), tokens.bob(), tokens.carol(), tokens.mod()]);
  });
  beforeEach(() => resetDb(pool!));
  afterAll(() => pool!.end());

  async function scenario() {
    const alicePack = (await call(app, "post", "/api/content/packs", alice, packBody({ visibility: "public" }))).body.id as string;
    const bobPack = (await call(app, "post", "/api/content/packs", bob, packBody({ visibility: "public" }))).body.id as string;
    await call(app, "post", `/api/content/packs/${bobPack}/shares`, bob, { userId: users.alice });
    await call(app, "post", `/api/content/packs/${bobPack}/report`, alice, { reason: "spam" });
    await call(app, "post", `/api/content/packs/${alicePack}/report`, bob, { reason: "spam" });
    const reportId = (await call(app, "get", "/api/content/reports", mod)).body.items.find((r: { packId: string }) => r.packId === bobPack).id;
    return { alicePack, bobPack, reportId };
  }

  it("deletes the user's packs, shares and reports, and anonymises what must stay", async () => {
    const { bobPack, reportId } = await scenario();
    const result = await processMessage(pool!, envelope({ userId: users.alice }));
    expect(result).toBe("processed");

    expect((await pool!.query("SELECT 1 FROM packs WHERE owner_id = $1", [users.alice])).rowCount).toBe(0);
    expect((await pool!.query("SELECT 1 FROM pack_shares WHERE user_id = $1", [users.alice])).rowCount).toBe(0);
    expect((await pool!.query("SELECT 1 FROM reports WHERE pack_id IN (SELECT id FROM packs WHERE owner_id = $1)", [users.alice])).rowCount).toBe(0);
    // Bob's pack and the report Alice made about it stay, without Alice's id.
    expect((await pool!.query("SELECT 1 FROM packs WHERE id = $1", [bobPack])).rowCount).toBe(1);
    const kept = await pool!.query("SELECT reporter_id FROM reports WHERE id = $1", [reportId]);
    expect(kept.rows[0].reporter_id).toBeNull();
    // Nothing in the database mentions Alice any more.
    for (const [table, column] of [["packs", "owner_id"], ["pack_shares", "user_id"], ["reports", "reporter_id"], ["moderation_log", "moderator_id"]]) {
      expect((await pool!.query(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [users.alice])).rowCount).toBe(0);
    }
  });

  it("anonymises the moderator in the audit log", async () => {
    const { reportId } = await scenario();
    await call(app, "post", `/api/content/reports/${reportId}/resolve`, mod, { action: "dismiss" });
    await processMessage(pool!, envelope({ userId: users.mod }));
    const { rows } = await pool!.query("SELECT moderator_id FROM moderation_log");
    expect(rows).toEqual([{ moderator_id: null }]);
  });

  it("handles the same event only once", async () => {
    await scenario();
    const message = envelope({ userId: users.bob }, { id: "event-1" });
    expect(await processMessage(pool!, message)).toBe("processed");
    await call(app, "post", "/api/content/packs", bob, packBody());
    expect(await processMessage(pool!, message)).toBe("duplicate");
    expect((await pool!.query("SELECT 1 FROM packs WHERE owner_id = $1", [users.bob])).rowCount).toBe(1);
  });

  it("does not touch other users", async () => {
    await call(app, "post", "/api/content/packs", carol, packBody());
    await processMessage(pool!, envelope({ userId: users.alice }));
    expect((await pool!.query("SELECT 1 FROM packs WHERE owner_id = $1", [users.carol])).rowCount).toBe(1);
  });

  it("accepts users without any data", async () => {
    expect(await eraseUser(pool!, "event-empty", "nobody")).toBe(true);
  });

  it("ignores other event types and rejects broken messages", async () => {
    expect(await processMessage(pool!, envelope({ gameId: "g1" }, { type: "game.finished" }))).toBe("ignored");
    await expect(processMessage(pool!, "not json")).rejects.toThrow();
    await expect(processMessage(pool!, JSON.stringify({ type: "user.deleted" }))).rejects.toThrow();
    await expect(processMessage(pool!, envelope({}))).rejects.toThrow(/userId/);
  });

  describe("delivery handling", () => {
    const message = (content: string) => ({ content: Buffer.from(content) }) as unknown as ConsumeMessage;
    const channel = () => ({ ack: vi.fn(), nack: vi.fn() });

    it("acknowledges handled and ignored messages", async () => {
      const ch = channel();
      await handleDelivery(pool!, ch, message(envelope({ userId: users.alice })));
      await handleDelivery(pool!, ch, message(envelope({}, { type: "game.finished" })));
      expect(ch.ack).toHaveBeenCalledTimes(2);
      expect(ch.nack).not.toHaveBeenCalled();
    });

    it("sends broken messages to the dead-letter queue without retrying", async () => {
      const ch = channel();
      const bad = message("{broken");
      await handleDelivery(pool!, ch, bad);
      expect(ch.nack).toHaveBeenCalledWith(bad, false, false);
      expect(ch.ack).not.toHaveBeenCalled();
    });

    it("asks for a retry when the database fails", async () => {
      const ch = channel();
      const failing = { connect: async () => Promise.reject(new Error("connection refused")) } as unknown as Parameters<typeof handleDelivery>[0];
      const msg = message(envelope({ userId: users.alice }));
      await handleDelivery(failing, ch, msg);
      expect(ch.nack).toHaveBeenCalledWith(msg, false, true);
    });

    it("ignores an empty delivery (consumer cancelled)", async () => {
      const ch = channel();
      await handleDelivery(pool!, ch, null);
      expect(ch.ack).not.toHaveBeenCalled();
    });
  });
});
