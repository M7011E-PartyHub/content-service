import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { remoteKeys } from "./auth.js";
import { createPool } from "./db/pool.js";
import { migrate } from "./db/migrate.js";
import { startConsumer } from "./events.js";

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level: "info", service: "content-service", msg, ...extra }));

const config = loadConfig();
const pool = createPool(config.databaseUrl);

const applied = await migrate(pool);
log(`database migrations: ${applied} applied`);

const app = createApp({
  pool,
  issuer: config.issuer,
  getKey: remoteKeys(config.jwksUri),
  autoHideReports: config.autoHideReports,
});
const server = app.listen(config.port, () => log(`listening on :${config.port}`));
const consumer = await startConsumer(config, pool);

// Rolling updates send SIGTERM: stop taking connections, finish open requests, then close.
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`${signal} received, shutting down`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  await consumer?.close().catch(() => undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end().catch(() => undefined);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
