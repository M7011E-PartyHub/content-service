import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { connectTestDb, resetDb } from "./db.js";
import { ISSUER, call, getKey, packBody, token, tokens, users } from "./helpers.js";

const pool = await connectTestDb();

describe.skipIf(!pool)("reports and moderation", () => {
  const app = createApp({ pool: pool!, issuer: ISSUER, getKey, autoHideReports: 3, writeLimits: { createPacks: 1000, reports: 1000 } });
  let alice: string, bob: string, carol: string, dave: string, mod: string, boss: string, guest: string;

  beforeAll(async () => {
    [alice, bob, carol, dave, mod, boss, guest] = await Promise.all([
      tokens.alice(), tokens.bob(), tokens.carol(), tokens.dave(), tokens.mod(), tokens.boss(), tokens.guest(),
    ]);
  });
  beforeEach(() => resetDb(pool!));
  afterAll(() => pool!.end());

  const publicPack = async () =>
    (await call(app, "post", "/api/content/packs", alice, packBody({ visibility: "public" }))).body.id as string;
  const report = (packId: string, who: string, reason = "spam") =>
    call(app, "post", `/api/content/packs/${packId}/report`, who, { reason, details: "Looks wrong" });
  const status = async (packId: string) =>
    (await pool!.query("SELECT status, hidden_reason FROM packs WHERE id = $1", [packId])).rows[0] as { status: string; hidden_reason: string | null };

  describe("creating a report", () => {
    it("accepts a report and does not hide the pack yet", async () => {
      const id = await publicPack();
      const res = await report(id, bob);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ packId: id, reason: "spam", status: "open", autoHidden: false });
      expect((await status(id)).status).toBe("active");
    });

    it("sanitises the details", async () => {
      const id = await publicPack();
      await call(app, "post", `/api/content/packs/${id}/report`, bob, { reason: "other", details: "<script>x</script>bad words" });
      const { rows } = await pool!.query("SELECT details FROM reports");
      expect(rows[0].details).toBe("bad words");
    });

    it("rejects guests, the owner, unknown reasons and reports about invisible packs", async () => {
      const id = await publicPack();
      expect((await report(id, guest)).status).toBe(403);
      expect((await report(id, alice)).status).toBe(403);
      expect((await call(app, "post", `/api/content/packs/${id}/report`, bob, { reason: "dislike" })).status).toBe(400);
      const priv = (await call(app, "post", "/api/content/packs", alice, packBody())).body.id as string;
      expect((await report(priv, bob)).status).toBe(404);
    });

    it("allows one open report per user and pack", async () => {
      const id = await publicPack();
      expect((await report(id, bob)).status).toBe(201);
      const again = await report(id, bob);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe("already_reported");
    });

    it("limits reports per user and hour", async () => {
      const limited = createApp({ pool: pool!, issuer: ISSUER, getKey, writeLimits: { createPacks: 100, reports: 2 } });
      const ids = [await publicPack(), await publicPack(), await publicPack()];
      expect((await call(limited, "post", `/api/content/packs/${ids[0]}/report`, bob, { reason: "spam" })).status).toBe(201);
      expect((await call(limited, "post", `/api/content/packs/${ids[1]}/report`, bob, { reason: "spam" })).status).toBe(201);
      expect((await call(limited, "post", `/api/content/packs/${ids[2]}/report`, bob, { reason: "spam" })).status).toBe(429);
    });
  });

  describe("automatic hiding", () => {
    it("hides a pack when three different users report it, and logs it", async () => {
      const id = await publicPack();
      await report(id, bob);
      await report(id, carol);
      const third = await report(id, dave);
      expect(third.body.autoHidden).toBe(true);
      expect(await status(id)).toEqual({ status: "hidden", hidden_reason: "auto" });
      const log = await pool!.query("SELECT action, moderator_id FROM moderation_log WHERE pack_id = $1", [id]);
      expect(log.rows).toEqual([{ action: "hide", moderator_id: null }]);
    });

    it("hides the pack from players and lists, but not from the owner or moderators", async () => {
      const id = await publicPack();
      for (const who of [bob, carol, dave]) await report(id, who);
      expect((await call(app, "get", `/api/content/packs/${id}`, bob)).status).toBe(404);
      expect((await call(app, "get", "/api/content/packs?scope=public", bob)).body.total).toBe(0);
      const owner = await call(app, "get", `/api/content/packs/${id}`, alice);
      expect(owner.status).toBe(200);
      expect(owner.body).toMatchObject({ status: "hidden", hiddenReason: "auto" });
      expect((await call(app, "get", `/api/content/packs/${id}`, mod)).status).toBe(200);
    });

    it("counts people, so one user cannot hide a pack alone", async () => {
      const id = await publicPack();
      await report(id, bob);
      await report(id, bob);
      expect((await status(id)).status).toBe("active");
    });
  });

  describe("moderator queue and decisions", () => {
    it("lists open reports with pack information for moderators", async () => {
      const id = await publicPack();
      await report(id, bob, "inappropriate");
      const res = await call(app, "get", "/api/content/reports", mod);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.items[0]).toMatchObject({ packId: id, packTitle: "Movie night", reporterId: users.bob, reason: "inappropriate", status: "open" });
      expect((await call(app, "get", "/api/content/reports?status=banana", mod)).status).toBe(400);
    });

    it("dismisses a report and leaves the pack alone", async () => {
      const id = await publicPack();
      const reportId = (await report(id, bob)).body.id;
      const res = await call(app, "post", `/api/content/reports/${reportId}/resolve`, mod, { action: "dismiss", note: "Fine to me" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ action: "dismiss", packDeleted: false, packHidden: false });
      expect((await call(app, "get", "/api/content/reports", mod)).body.total).toBe(0);
      expect((await call(app, "get", "/api/content/reports?status=dismissed", mod)).body.total).toBe(1);
    });

    it("restores an auto-hidden pack only after every open report is dismissed", async () => {
      const id = await publicPack();
      const ids: string[] = [];
      for (const who of [bob, carol, dave]) ids.push((await report(id, who)).body.id);
      await call(app, "post", `/api/content/reports/${ids[0]}/resolve`, mod, { action: "dismiss" });
      await call(app, "post", `/api/content/reports/${ids[1]}/resolve`, mod, { action: "dismiss" });
      expect((await status(id)).status).toBe("hidden");
      const last = await call(app, "post", `/api/content/reports/${ids[2]}/resolve`, mod, { action: "dismiss" });
      expect(last.body.packHidden).toBe(false);
      expect((await status(id)).status).toBe("active");
    });

    it("hides a pack by moderator decision and closes its other reports", async () => {
      const id = await publicPack();
      const first = (await report(id, bob)).body.id;
      await report(id, carol);
      const res = await call(app, "post", `/api/content/reports/${first}/resolve`, mod, { action: "hide", note: "Offensive" });
      expect(res.body).toMatchObject({ packHidden: true, packDeleted: false });
      expect(await status(id)).toEqual({ status: "hidden", hidden_reason: "moderator" });
      expect((await call(app, "get", "/api/content/reports", mod)).body.total).toBe(0);
    });

    it("keeps a pack hidden by a moderator even if another report is dismissed later", async () => {
      const id = await publicPack();
      const first = (await report(id, bob)).body.id;
      await call(app, "post", `/api/content/reports/${first}/resolve`, mod, { action: "hide" });
      await report(id, carol); // allowed: the pack is visible to moderators, but carol cannot see it
      expect((await status(id)).hidden_reason).toBe("moderator");
    });

    it("deletes a pack with its questions and reports, but keeps the audit log", async () => {
      const id = await publicPack();
      const reportId = (await report(id, bob)).body.id;
      const res = await call(app, "post", `/api/content/reports/${reportId}/resolve`, boss, { action: "delete", note: "Illegal content" });
      expect(res.body.packDeleted).toBe(true);
      expect((await pool!.query("SELECT 1 FROM packs")).rowCount).toBe(0);
      expect((await pool!.query("SELECT 1 FROM questions")).rowCount).toBe(0);
      expect((await pool!.query("SELECT 1 FROM reports")).rowCount).toBe(0);
      const log = await pool!.query("SELECT action, note, pack_id FROM moderation_log");
      expect(log.rows).toEqual([{ action: "delete", note: "Illegal content", pack_id: id }]);
    });

    it("does not resolve the same report twice, and answers 404 for unknown reports", async () => {
      const id = await publicPack();
      const reportId = (await report(id, bob)).body.id;
      await call(app, "post", `/api/content/reports/${reportId}/resolve`, mod, { action: "dismiss" });
      const again = await call(app, "post", `/api/content/reports/${reportId}/resolve`, mod, { action: "hide" });
      expect(again.status).toBe(409);
      expect((await call(app, "post", "/api/content/reports/99999999-9999-4999-8999-999999999999/resolve", mod, { action: "hide" })).status).toBe(404);
      expect((await call(app, "post", `/api/content/reports/${reportId}/resolve`, mod, { action: "explode" })).status).toBe(400);
    });

    it("restricts decisions to moderators and admins", async () => {
      const id = await publicPack();
      const reportId = (await report(id, bob)).body.id;
      expect((await call(app, "post", `/api/content/reports/${reportId}/resolve`, bob, { action: "delete" })).status).toBe(403);
      expect((await call(app, "post", `/api/content/reports/${reportId}/resolve`, alice, { action: "dismiss" })).status).toBe(403);
      expect((await call(app, "get", "/api/content/reports", alice)).status).toBe(403);
    });

    it("lets a moderator show a hidden pack again, and logs the moderator", async () => {
      const id = await publicPack();
      for (const who of [bob, carol, dave]) await report(id, who);
      expect((await call(app, "post", `/api/content/packs/${id}/unhide`, alice, {})).status).toBe(403);
      const res = await call(app, "post", `/api/content/packs/${id}/unhide`, mod, { note: "Checked, it is fine" });
      expect(res.status).toBe(200);
      expect((await status(id)).status).toBe("active");
      const log = await pool!.query("SELECT action, moderator_id FROM moderation_log WHERE action = 'unhide'");
      expect(log.rows).toEqual([{ action: "unhide", moderator_id: users.mod }]);
      expect((await call(app, "post", `/api/content/packs/${id}/unhide`, mod, {})).status).toBe(409);
    });

    it("answers 404 when unhiding a pack that does not exist", async () => {
      expect((await call(app, "post", "/api/content/packs/99999999-9999-4999-8999-999999999999/unhide", mod, {})).status).toBe(404);
    });
  });

  it("works for admins through the same checks (admin token without moderator role)", async () => {
    const adminOnly = await token(users.boss, ["admin"]);
    const id = await publicPack();
    await report(id, bob);
    expect((await call(app, "get", "/api/content/reports", adminOnly)).status).toBe(200);
  });
});
