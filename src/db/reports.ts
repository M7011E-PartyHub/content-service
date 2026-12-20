import { HttpError } from "../http.js";
import { withTransaction, type Pool } from "./pool.js";

export interface ReportRow {
  id: string;
  pack_id: string;
  reporter_id: string | null;
  reason: string;
  details: string;
  status: "open" | "resolved" | "dismissed";
  created_at: Date;
  resolved_at: Date | null;
}

export interface ReportListItem extends ReportRow {
  pack_title: string;
  pack_status: "active" | "hidden";
  pack_owner_id: string;
}

export async function createReport(
  pool: Pool,
  input: { packId: string; reporterId: string; reason: string; details: string; autoHideAt: number },
): Promise<{ report: ReportRow; autoHidden: boolean }> {
  return withTransaction(pool, async (client) => {
    // Lock the pack row so two simultaneous reports cannot both miss the auto-hide threshold.
    await client.query("SELECT id FROM packs WHERE id = $1 FOR UPDATE", [input.packId]);
    const inserted = await client.query<ReportRow>(
      `INSERT INTO reports (pack_id, reporter_id, reason, details)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (pack_id, reporter_id) WHERE status = 'open' AND reporter_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [input.packId, input.reporterId, input.reason, input.details],
    );
    const report = inserted.rows[0];
    if (!report) throw new HttpError(409, "already_reported", "You already have an open report for this pack");

    const { rows } = await client.query<{ n: number }>(
      "SELECT count(DISTINCT reporter_id)::int AS n FROM reports WHERE pack_id = $1 AND status = 'open'",
      [input.packId],
    );
    let autoHidden = false;
    if ((rows[0]?.n ?? 0) >= input.autoHideAt) {
      const hidden = await client.query(
        `UPDATE packs SET status = 'hidden', hidden_reason = 'auto', updated_at = now()
          WHERE id = $1 AND status = 'active'`,
        [input.packId],
      );
      autoHidden = (hidden.rowCount ?? 0) > 0;
      if (autoHidden) {
        await client.query(
          "INSERT INTO moderation_log (report_id, pack_id, moderator_id, action, note) VALUES ($1, $2, NULL, 'hide', $3)",
          [report.id, input.packId, `Hidden automatically after ${input.autoHideAt} open reports`],
        );
      }
    }
    return { report, autoHidden };
  });
}

export async function listReports(
  pool: Pool,
  status: string,
  limit: number,
  offset: number,
): Promise<{ rows: ReportListItem[]; total: number }> {
  const { rows } = await pool.query<ReportListItem & { total: number }>(
    `SELECT r.*, p.title AS pack_title, p.status AS pack_status, p.owner_id AS pack_owner_id,
            count(*) OVER ()::int AS total
       FROM reports r JOIN packs p ON p.id = r.pack_id
      WHERE r.status = $1
      ORDER BY r.created_at, r.id
      LIMIT $2 OFFSET $3`,
    [status, limit, offset],
  );
  return { rows, total: rows[0]?.total ?? 0 };
}

export type Resolution = "dismiss" | "hide" | "delete";

export async function resolveReport(
  pool: Pool,
  input: { reportId: string; moderatorId: string; action: Resolution; note: string },
): Promise<{ packDeleted: boolean; packHidden: boolean }> {
  return withTransaction(pool, async (client) => {
    const found = await client.query<ReportRow>("SELECT * FROM reports WHERE id = $1 FOR UPDATE", [input.reportId]);
    const report = found.rows[0];
    if (!report) throw new HttpError(404, "not_found", "Report not found");
    if (report.status !== "open") throw new HttpError(409, "already_resolved", "This report was already handled");

    await client.query("SELECT id FROM packs WHERE id = $1 FOR UPDATE", [report.pack_id]);
    await client.query(
      "INSERT INTO moderation_log (report_id, pack_id, moderator_id, action, note) VALUES ($1, $2, $3, $4, $5)",
      [report.id, report.pack_id, input.moderatorId, input.action, input.note],
    );

    if (input.action === "delete") {
      await client.query("DELETE FROM packs WHERE id = $1", [report.pack_id]); // reports go with it
      return { packDeleted: true, packHidden: false };
    }

    if (input.action === "hide") {
      await client.query(
        `UPDATE packs SET status = 'hidden', hidden_reason = 'moderator', updated_at = now() WHERE id = $1`,
        [report.pack_id],
      );
      await client.query(
        "UPDATE reports SET status = 'resolved', resolved_at = now() WHERE pack_id = $1 AND status = 'open'",
        [report.pack_id],
      );
      return { packDeleted: false, packHidden: true };
    }

    // dismiss: only this report. A pack hidden automatically comes back once no open report is left.
    await client.query("UPDATE reports SET status = 'dismissed', resolved_at = now() WHERE id = $1", [report.id]);
    const left = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM reports WHERE pack_id = $1 AND status = 'open'",
      [report.pack_id],
    );
    let packHidden = false;
    if ((left.rows[0]?.n ?? 0) === 0) {
      await client.query(
        `UPDATE packs SET status = 'active', hidden_reason = NULL, updated_at = now()
          WHERE id = $1 AND hidden_reason = 'auto'`,
        [report.pack_id],
      );
    }
    const pack = await client.query<{ status: string }>("SELECT status FROM packs WHERE id = $1", [report.pack_id]);
    packHidden = pack.rows[0]?.status === "hidden";
    return { packDeleted: false, packHidden };
  });
}

export async function unhidePack(pool: Pool, packId: string, moderatorId: string, note: string): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE packs SET status = 'active', hidden_reason = NULL, updated_at = now()
        WHERE id = $1 AND status = 'hidden'`,
      [packId],
    );
    if ((rowCount ?? 0) === 0) return false;
    await client.query(
      "INSERT INTO moderation_log (pack_id, moderator_id, action, note) VALUES ($1, $2, 'unhide', $3)",
      [packId, moderatorId, note],
    );
    return true;
  });
}
