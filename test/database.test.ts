import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { migrate } from "../src/db/migrate.js";
import { connectTestDb, resetDb } from "./db.js";
import { users } from "./helpers.js";

const pool = await connectTestDb();

describe.skipIf(!pool)("schema", () => {
  beforeEach(() => resetDb(pool!));
  afterAll(() => pool!.end());

  const insertPack = (overrides: Partial<Record<string, string>> = {}) =>
    pool!.query(
      "INSERT INTO packs (owner_id, title, visibility, status, hidden_reason) VALUES ($1, $2, $3, $4, $5) RETURNING id",
      [users.alice, overrides.title ?? "A pack", overrides.visibility ?? "private", overrides.status ?? "active", overrides.hidden_reason ?? null],
    );

  it("applies migrations once", async () => {
    expect(await migrate(pool!)).toBe(0);
    const { rows } = await pool!.query("SELECT count(*)::int AS n FROM schema_migrations");
    expect(rows[0].n).toBe(5);
  });

  it("stops and rolls back a failing migration", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mig-"));
    await writeFile(path.join(dir, "9000000000000_broken.sql"), "CREATE TABLE temp_ok (id int); SELECT * FROM table_that_does_not_exist;");
    await expect(migrate(pool!, dir)).rejects.toThrow(/9000000000000_broken\.sql failed/);
    expect((await pool!.query("SELECT to_regclass('temp_ok') AS t")).rows[0].t).toBeNull();
  });

  it.each([
    ["a too short title", { title: "ab" }],
    ["an unknown visibility", { visibility: "friends" }],
    ["a hidden pack without reason", { status: "hidden" }],
    ["a reason on an active pack", { hidden_reason: "auto" }],
  ])("refuses %s", async (_name, overrides) => {
    await expect(insertPack(overrides)).rejects.toThrow();
  });

  it("refuses questions with bad options, answer or time", async () => {
    const id = (await insertPack()).rows[0].id;
    const insert = (options: string, correct: number, time = 20, position = 0) =>
      pool!.query(
        "INSERT INTO questions (pack_id, position, text, options, correct_index, time_limit_seconds) VALUES ($1, $2, 'Q', $3::jsonb, $4, $5)",
        [id, position, options, correct, time],
      );
    await expect(insert('["only"]', 0)).rejects.toThrow();
    await expect(insert('["a","b","c","d","e"]', 0)).rejects.toThrow();
    await expect(insert('"not an array"', 0)).rejects.toThrow();
    await expect(insert('["a","b"]', 4)).rejects.toThrow();
    await expect(insert('["a","b"]', 0, 1)).rejects.toThrow();
    await insert('["a","b"]', 1);
    await expect(insert('["a","b"]', 1)).rejects.toThrow(/questions_pack_position_unique/);
  });

  it("deletes questions, shares and reports with their pack", async () => {
    const id = (await insertPack()).rows[0].id;
    await pool!.query("INSERT INTO questions (pack_id, position, text, options, correct_index) VALUES ($1, 0, 'Q', '[\"a\",\"b\"]', 0)", [id]);
    await pool!.query("INSERT INTO pack_shares (pack_id, user_id) VALUES ($1, 'u1')", [id]);
    await pool!.query("INSERT INTO reports (pack_id, reporter_id, reason) VALUES ($1, 'u1', 'spam')", [id]);
    await pool!.query("DELETE FROM packs WHERE id = $1", [id]);
    for (const table of ["questions", "pack_shares", "reports"]) {
      expect((await pool!.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
    }
  });

  it("allows only one open report per user, but a new one after it is closed", async () => {
    const id = (await insertPack()).rows[0].id;
    const add = () => pool!.query("INSERT INTO reports (pack_id, reporter_id, reason) VALUES ($1, 'u1', 'spam')", [id]);
    await add();
    await expect(add()).rejects.toThrow(/reports_one_open_per_user_idx/);
    await pool!.query("UPDATE reports SET status = 'dismissed'");
    await add();
  });
});
