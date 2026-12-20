import { migrate } from "../src/db/migrate.js";
import { createPool, type Pool } from "../src/db/pool.js";

const url = process.env.TEST_DATABASE_URL ?? "postgres://partyhub@127.0.0.1:5432/contentdb_test";

/** Connects to the test database (creating it if needed). Returns null when Postgres is not reachable. */
export async function connectTestDb(): Promise<Pool | null> {
  const parsed = new URL(url);
  const name = parsed.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error("unsafe test database name");
  const admin = createPool(Object.assign(new URL(url), { pathname: "/postgres" }).toString());
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${name}`);
  } catch (err) {
    console.warn(`[tests] PostgreSQL not available (${(err as Error).message}).`);
    console.warn("[tests] Database tests will be SKIPPED. Set TEST_DATABASE_URL to run them.");
    await admin.end().catch(() => undefined);
    return null;
  }
  await admin.end();
  const pool = createPool(url);
  await migrate(pool);
  return pool;
}

export async function resetDb(pool: Pool): Promise<void> {
  await pool.query("TRUNCATE packs, reports, moderation_log, processed_events CASCADE");
}
