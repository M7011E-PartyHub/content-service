import { Router } from "express";
import { requireStaff } from "../auth.js";
import type { Pool } from "../db/pool.js";
import { listReports, resolveReport } from "../db/reports.js";
import { requireUuid } from "../http.js";
import { parse, reportListQuerySchema, resolveSchema } from "../validation.js";

export function reportRoutes(pool: Pool): Router {
  const router = Router();
  router.use("/reports", requireStaff);

  router.get("/reports", async (req, res) => {
    const query = parse(reportListQuerySchema, req.query);
    const { rows, total } = await listReports(pool, query.status, query.limit, query.offset);
    res.json({
      items: rows.map((r) => ({
        id: r.id,
        packId: r.pack_id,
        packTitle: r.pack_title,
        packStatus: r.pack_status,
        packOwnerId: r.pack_owner_id,
        reporterId: r.reporter_id,
        reason: r.reason,
        details: r.details,
        status: r.status,
        createdAt: r.created_at.toISOString(),
        resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
      })),
      total,
      limit: query.limit,
      offset: query.offset,
    });
  });

  router.post("/reports/:id/resolve", async (req, res) => {
    const reportId = requireUuid(req.params.id, "report id");
    const { action, note } = parse(resolveSchema, req.body);
    const result = await resolveReport(pool, { reportId, moderatorId: req.user!.id, action, note });
    res.json({ id: reportId, action, ...result });
  });

  return router;
}
