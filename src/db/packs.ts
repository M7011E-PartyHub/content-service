import type { PoolClient } from "pg";
import { HttpError } from "../http.js";
import { isStaff, type AuthUser } from "../auth.js";
import type { z } from "zod";
import type { createPackSchema, listQuerySchema, questionSchema, updatePackSchema } from "../validation.js";
import { withTransaction, type Pool } from "./pool.js";

export const MAX_PACKS_PER_USER = 50;
export const MAX_SHARES_PER_PACK = 50;

export interface PackRow {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  language: string;
  visibility: "private" | "public";
  status: "active" | "hidden";
  hidden_reason: "auto" | "moderator" | null;
  created_at: Date;
  updated_at: Date;
}

export interface QuestionRow {
  id: string;
  position: number;
  text: string;
  options: string[];
  correct_index: number;
  time_limit_seconds: number;
}

type QuestionInput = z.output<typeof questionSchema>;
type CreateInput = z.output<typeof createPackSchema>;
type UpdateInput = z.output<typeof updatePackSchema>;
type ListQuery = z.output<typeof listQuerySchema>;

async function insertQuestions(client: PoolClient, packId: string, questions: QuestionInput[]): Promise<void> {
  for (const [position, q] of questions.entries()) {
    await client.query(
      `INSERT INTO questions (pack_id, position, text, options, correct_index, time_limit_seconds)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
      [packId, position, q.text, JSON.stringify(q.options), q.correctIndex, q.timeLimitSeconds],
    );
  }
}

export async function createPack(pool: Pool, ownerId: string, input: CreateInput): Promise<string> {
  return withTransaction(pool, async (client) => {
    // Serialise creations of the same user so the per-user limit cannot be raced.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`packs:${ownerId}`]);
    const { rows: counted } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM packs WHERE owner_id = $1",
      [ownerId],
    );
    if ((counted[0]?.n ?? 0) >= MAX_PACKS_PER_USER) {
      throw new HttpError(409, "limit_reached", `You can have at most ${MAX_PACKS_PER_USER} packs`);
    }
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO packs (owner_id, title, description, language, visibility)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [ownerId, input.title, input.description, input.language, input.visibility],
    );
    const id = rows[0]!.id;
    await insertQuestions(client, id, input.questions);
    return id;
  });
}

export async function getPack(pool: Pool, id: string): Promise<PackRow | null> {
  const { rows } = await pool.query<PackRow>("SELECT * FROM packs WHERE id = $1", [id]);
  return rows[0] ?? null;
}

export async function getQuestions(pool: Pool, packId: string): Promise<QuestionRow[]> {
  const { rows } = await pool.query<QuestionRow>(
    `SELECT id, position, text, options, correct_index, time_limit_seconds
       FROM questions WHERE pack_id = $1 ORDER BY position`,
    [packId],
  );
  return rows;
}

export async function isSharedWith(pool: Pool, packId: string, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query("SELECT 1 FROM pack_shares WHERE pack_id = $1 AND user_id = $2", [packId, userId]);
  return (rowCount ?? 0) > 0;
}

/** Owner and staff always; everybody else only sees active packs that are public or shared with them. */
export async function canView(pool: Pool, pack: PackRow, user: AuthUser): Promise<boolean> {
  if (pack.owner_id === user.id || isStaff(user)) return true;
  if (pack.status !== "active") return false;
  if (pack.visibility === "public") return true;
  return isSharedWith(pool, pack.id, user.id);
}

export interface PackListItem extends PackRow {
  question_count: number;
}

export async function listPacks(
  pool: Pool,
  userId: string,
  query: ListQuery,
): Promise<{ rows: PackListItem[]; total: number }> {
  const params: unknown[] = [userId];
  const shared = "EXISTS (SELECT 1 FROM pack_shares s WHERE s.pack_id = p.id AND s.user_id = $1)";
  // Only fixed fragments are concatenated here; every value goes through a bind parameter.
  const scopes = {
    mine: "p.owner_id = $1",
    // $1 must appear in every variant, otherwise Postgres cannot infer its type.
    public: "p.visibility = 'public' AND p.status = 'active' AND $1::text IS NOT NULL",
    shared: `p.status = 'active' AND ${shared}`,
    available: `(p.owner_id = $1 OR (p.status = 'active' AND (p.visibility = 'public' OR ${shared})))`,
  } as const;
  const where: string[] = [scopes[query.scope]];
  if (query.q) {
    params.push(query.q);
    where.push(`(strpos(lower(p.title), lower($${params.length})) > 0 OR strpos(lower(p.description), lower($${params.length})) > 0)`);
  }
  params.push(query.limit, query.offset);
  const sql = `
    SELECT p.*, (SELECT count(*)::int FROM questions q WHERE q.pack_id = p.id) AS question_count,
           count(*) OVER ()::int AS total
      FROM packs p
     WHERE ${where.join(" AND ")}
     ORDER BY p.created_at DESC, p.id
     LIMIT $${params.length - 1} OFFSET $${params.length}`;
  const { rows } = await pool.query<PackListItem & { total: number }>(sql, params);
  return { rows, total: rows[0]?.total ?? 0 };
}

export async function updatePack(pool: Pool, id: string, input: UpdateInput): Promise<void> {
  await withTransaction(pool, async (client) => {
    const sets: string[] = ["updated_at = now()"];
    const params: unknown[] = [];
    const add = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (input.title !== undefined) add("title", input.title);
    if (input.description !== undefined) add("description", input.description);
    if (input.language !== undefined) add("language", input.language);
    if (input.visibility !== undefined) add("visibility", input.visibility);
    params.push(id);
    await client.query(`UPDATE packs SET ${sets.join(", ")} WHERE id = $${params.length}`, params);
    if (input.questions !== undefined) {
      await client.query("DELETE FROM questions WHERE pack_id = $1", [id]);
      await insertQuestions(client, id, input.questions);
    }
  });
}

export async function deletePack(pool: Pool, id: string): Promise<void> {
  await pool.query("DELETE FROM packs WHERE id = $1", [id]);
}

export async function listShares(pool: Pool, packId: string): Promise<string[]> {
  const { rows } = await pool.query<{ user_id: string }>(
    "SELECT user_id FROM pack_shares WHERE pack_id = $1 ORDER BY created_at, user_id",
    [packId],
  );
  return rows.map((r) => r.user_id);
}

export async function addShare(pool: Pool, packId: string, userId: string): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`shares:${packId}`]);
    const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM pack_shares WHERE pack_id = $1", [packId]);
    const result = await client.query(
      "INSERT INTO pack_shares (pack_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [packId, userId],
    );
    if ((result.rowCount ?? 0) === 0) return false; // already shared
    if ((rows[0]?.n ?? 0) >= MAX_SHARES_PER_PACK) {
      throw new HttpError(409, "limit_reached", `A pack can be shared with at most ${MAX_SHARES_PER_PACK} users`);
    }
    return true;
  });
}

export async function removeShare(pool: Pool, packId: string, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query("DELETE FROM pack_shares WHERE pack_id = $1 AND user_id = $2", [packId, userId]);
  return (rowCount ?? 0) > 0;
}
