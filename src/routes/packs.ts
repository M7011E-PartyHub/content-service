import { Router, type RequestHandler } from "express";
import { hasAnyRole, isStaff, requireMember, requireStaff, type AuthUser } from "../auth.js";
import {
  addShare,
  canView,
  createPack,
  deletePack,
  getPack,
  getQuestions,
  listPacks,
  listShares,
  removeShare,
  updatePack,
  type PackRow,
  type QuestionRow,
} from "../db/packs.js";
import { createReport, unhidePack } from "../db/reports.js";
import type { Pool } from "../db/pool.js";
import { HttpError, requireUuid } from "../http.js";
import {
  createPackSchema,
  listQuerySchema,
  noteSchema,
  parse,
  reportSchema,
  shareSchema,
  updatePackSchema,
} from "../validation.js";

export interface PackRoutesOptions {
  pool: Pool;
  autoHideReports: number;
  createLimiter: RequestHandler;
  reportLimiter: RequestHandler;
}

export function serializePack(pack: PackRow, user: AuthUser, extra: { questionCount?: number } = {}) {
  const isOwner = pack.owner_id === user.id;
  return {
    id: pack.id,
    ownerId: pack.owner_id,
    title: pack.title,
    description: pack.description,
    language: pack.language,
    visibility: pack.visibility,
    status: pack.status,
    // Why a pack is hidden is shown to the owner and the moderators only.
    ...(isOwner || isStaff(user) ? { hiddenReason: pack.hidden_reason } : {}),
    isOwner,
    ...(extra.questionCount !== undefined ? { questionCount: extra.questionCount } : {}),
    createdAt: pack.created_at.toISOString(),
    updatedAt: pack.updated_at.toISOString(),
  };
}

/** Correct answers go to the owner, moderators and hosts (the game server starts a game with a host token). */
export function canSeeAnswers(pack: PackRow, user: AuthUser): boolean {
  return pack.owner_id === user.id || isStaff(user) || hasAnyRole(user, ["host"]);
}

export function serializeQuestion(q: QuestionRow, withAnswer: boolean) {
  return {
    id: q.id,
    position: q.position,
    text: q.text,
    options: q.options,
    timeLimitSeconds: q.time_limit_seconds,
    ...(withAnswer ? { correctIndex: q.correct_index } : {}),
  };
}

export function packRoutes(options: PackRoutesOptions): Router {
  const { pool } = options;
  const router = Router();

  /** Loads a pack the caller may see. Anything else is a 404, so private packs do not leak their existence. */
  async function visiblePack(id: string | undefined, user: AuthUser): Promise<PackRow> {
    const pack = await getPack(pool, requireUuid(id, "pack id"));
    if (!pack || !(await canView(pool, pack, user))) throw new HttpError(404, "not_found", "Pack not found");
    return pack;
  }

  function ownedBy(pack: PackRow, user: AuthUser): void {
    if (pack.owner_id !== user.id) throw new HttpError(403, "forbidden", "Only the owner can do this");
  }

  router.get("/packs", async (req, res) => {
    const user = req.user!;
    const query = parse(listQuerySchema, req.query);
    const { rows, total } = await listPacks(pool, user.id, query);
    res.json({
      items: rows.map((r) => serializePack(r, user, { questionCount: r.question_count })),
      total,
      limit: query.limit,
      offset: query.offset,
    });
  });

  router.post("/packs", requireMember, options.createLimiter, async (req, res) => {
    const user = req.user!;
    const input = parse(createPackSchema, req.body);
    const id = await createPack(pool, user.id, input);
    const pack = (await getPack(pool, id))!;
    const questions = await getQuestions(pool, id);
    res
      .status(201)
      .location(`/api/content/packs/${id}`)
      .json({ ...serializePack(pack, user, { questionCount: questions.length }), questions: questions.map((q) => serializeQuestion(q, true)) });
  });

  router.get("/packs/:id", async (req, res) => {
    const user = req.user!;
    const pack = await visiblePack(req.params.id, user);
    const questions = await getQuestions(pool, pack.id);
    const withAnswer = canSeeAnswers(pack, user);
    res.json({
      ...serializePack(pack, user, { questionCount: questions.length }),
      questions: questions.map((q) => serializeQuestion(q, withAnswer)),
    });
  });

  router.put("/packs/:id", requireMember, async (req, res) => {
    const user = req.user!;
    const pack = await visiblePack(req.params.id, user);
    ownedBy(pack, user);
    const input = parse(updatePackSchema, req.body);
    await updatePack(pool, pack.id, input);
    const updated = (await getPack(pool, pack.id))!;
    const questions = await getQuestions(pool, pack.id);
    res.json({ ...serializePack(updated, user, { questionCount: questions.length }), questions: questions.map((q) => serializeQuestion(q, true)) });
  });

  router.delete("/packs/:id", requireMember, async (req, res) => {
    const user = req.user!;
    const pack = await visiblePack(req.params.id, user);
    if (pack.owner_id !== user.id && !hasAnyRole(user, ["admin"])) {
      throw new HttpError(403, "forbidden", "Only the owner or an admin can delete a pack");
    }
    await deletePack(pool, pack.id);
    res.status(204).end();
  });

  // ---- sharing ----------------------------------------------------------------------------

  router.get("/packs/:id/shares", requireMember, async (req, res) => {
    const user = req.user!;
    const pack = await visiblePack(req.params.id, user);
    ownedBy(pack, user);
    res.json({ items: await listShares(pool, pack.id) });
  });

  router.post("/packs/:id/shares", requireMember, async (req, res) => {
    const user = req.user!;
    const pack = await visiblePack(req.params.id, user);
    ownedBy(pack, user);
    const { userId } = parse(shareSchema, req.body);
    if (userId === user.id) throw new HttpError(400, "validation_error", "You cannot share a pack with yourself");
    const created = await addShare(pool, pack.id, userId);
    res.status(created ? 201 : 200).json({ packId: pack.id, userId });
  });

  router.delete("/packs/:id/shares/:userId", requireMember, async (req, res) => {
    const user = req.user!;
    const pack = await visiblePack(req.params.id, user);
    ownedBy(pack, user);
    const removed = await removeShare(pool, pack.id, String(req.params.userId));
    if (!removed) throw new HttpError(404, "not_found", "This pack is not shared with that user");
    res.status(204).end();
  });

  // ---- reports and moderation -------------------------------------------------------------

  router.post("/packs/:id/report", requireMember, options.reportLimiter, async (req, res) => {
    const user = req.user!;
    const pack = await visiblePack(req.params.id, user);
    if (pack.owner_id === user.id) throw new HttpError(403, "forbidden", "You cannot report your own pack");
    const input = parse(reportSchema, req.body);
    const { report, autoHidden } = await createReport(pool, {
      packId: pack.id,
      reporterId: user.id,
      reason: input.reason,
      details: input.details,
      autoHideAt: options.autoHideReports,
    });
    res.status(201).json({ id: report.id, packId: pack.id, reason: report.reason, status: report.status, autoHidden });
  });

  router.post("/packs/:id/unhide", requireStaff, async (req, res) => {
    const user = req.user!;
    const id = requireUuid(req.params.id, "pack id");
    const { note } = parse(noteSchema, req.body);
    if (!(await getPack(pool, id))) throw new HttpError(404, "not_found", "Pack not found");
    if (!(await unhidePack(pool, id, user.id, note))) throw new HttpError(409, "not_hidden", "This pack is not hidden");
    res.json({ id, status: "active" });
  });

  return router;
}
