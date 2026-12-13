import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MAX_PACKS_PER_USER } from "../src/db/packs.js";
import { connectTestDb, resetDb } from "./db.js";
import { ISSUER, call, getKey, packBody, question, tokens, users } from "./helpers.js";

const pool = await connectTestDb();

describe.skipIf(!pool)("packs", () => {
  const app = createApp({ pool: pool!, issuer: ISSUER, getKey, writeLimits: { createPacks: 1000, reports: 1000 } });
  let alice: string, bob: string, host: string, mod: string, boss: string, guest: string;

  beforeAll(async () => {
    [alice, bob, host, mod, boss, guest] = await Promise.all([
      tokens.alice(), tokens.bob(), tokens.host(), tokens.mod(), tokens.boss(), tokens.guest(),
    ]);
  });
  beforeEach(() => resetDb(pool!));
  afterAll(() => pool!.end());

  const create = async (bearer = alice, overrides: Record<string, unknown> = {}) => {
    const res = await call(app, "post", "/api/content/packs", bearer, packBody(overrides));
    expect(res.status).toBe(201);
    return res.body as { id: string; questions: { id: string }[] };
  };

  describe("create and read", () => {
    it("creates a pack with questions, owner from the token and the owner's answers", async () => {
      const res = await call(app, "post", "/api/content/packs", alice, packBody());
      expect(res.status).toBe(201);
      expect(res.headers.location).toBe(`/api/content/packs/${res.body.id}`);
      expect(res.body).toMatchObject({ ownerId: users.alice, title: "Movie night", visibility: "private", status: "active", isOwner: true, questionCount: 2 });
      expect(res.body.questions.map((q: { position: number }) => q.position)).toEqual([0, 1]);
      expect(res.body.questions[0]).toMatchObject({ correctIndex: 1, timeLimitSeconds: 15 });
    });

    it("cannot be created for someone else", async () => {
      const res = await call(app, "post", "/api/content/packs", alice, packBody({ ownerId: users.bob }));
      expect(res.status).toBe(400);
    });

    it("rejects invalid bodies with the problem paths", async () => {
      const res = await call(app, "post", "/api/content/packs", alice, packBody({ title: "x", questions: [{ text: "q", options: ["only one"], correctIndex: 0 }] }));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_error");
      expect(res.body.error.details.length).toBeGreaterThanOrEqual(2);
    });

    it("limits the number of packs per user", async () => {
      await pool!.query(
        "INSERT INTO packs (owner_id, title) SELECT $1, 'Pack ' || g FROM generate_series(1, $2) g",
        [users.alice, MAX_PACKS_PER_USER],
      );
      const res = await call(app, "post", "/api/content/packs", alice, packBody());
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("limit_reached");
    });

    it("returns 400 for ids that are not UUIDs and 404 for unknown ones", async () => {
      expect((await call(app, "get", "/api/content/packs/123", alice)).status).toBe(400);
      expect((await call(app, "get", "/api/content/packs/99999999-9999-4999-8999-999999999999", alice)).status).toBe(404);
    });
  });

  describe("visibility", () => {
    it("hides private packs from other users, as if they did not exist", async () => {
      const pack = await create(alice);
      expect((await call(app, "get", `/api/content/packs/${pack.id}`, bob)).status).toBe(404);
      expect((await call(app, "put", `/api/content/packs/${pack.id}`, bob, { title: "Mine now" })).status).toBe(404);
      expect((await call(app, "delete", `/api/content/packs/${pack.id}`, bob)).status).toBe(404);
    });

    it("shows public packs to everybody, guests included, without answers", async () => {
      const pack = await create(alice, { visibility: "public" });
      for (const who of [bob, guest]) {
        const res = await call(app, "get", `/api/content/packs/${pack.id}`, who);
        expect(res.status).toBe(200);
        expect(res.body.isOwner).toBe(false);
        expect(res.body.questions).toHaveLength(2);
        for (const q of res.body.questions) expect(q).not.toHaveProperty("correctIndex");
      }
    });

    it("gives the correct answers to the owner, hosts and moderators only", async () => {
      const pack = await create(alice, { visibility: "public" });
      for (const who of [alice, host, mod]) {
        const res = await call(app, "get", `/api/content/packs/${pack.id}`, who);
        expect(res.body.questions[0].correctIndex).toBe(1);
      }
      const res = await call(app, "get", `/api/content/packs/${pack.id}`, bob);
      expect(res.body.questions[0]).not.toHaveProperty("correctIndex");
    });

    it("lets moderators see private packs", async () => {
      const pack = await create(alice);
      expect((await call(app, "get", `/api/content/packs/${pack.id}`, mod)).status).toBe(200);
    });
  });

  describe("listing", () => {
    it("lists own, public and shared packs by scope", async () => {
      const priv = await create(alice, { title: "Alice private" });
      const pub = await create(alice, { title: "Alice public", visibility: "public" });
      const bobs = await create(bob, { title: "Bob private" });
      await call(app, "post", `/api/content/packs/${bobs.id}/shares`, bob, { userId: users.alice });

      const titles = async (scope: string, who = alice) =>
        ((await call(app, "get", `/api/content/packs?scope=${scope}`, who)).body.items as { title: string }[]).map((i) => i.title).sort();

      expect(await titles("mine")).toEqual(["Alice private", "Alice public"]);
      expect(await titles("public")).toEqual(["Alice public"]);
      expect(await titles("shared")).toEqual(["Bob private"]);
      expect(await titles("available")).toEqual(["Alice private", "Alice public", "Bob private"]);
      expect(await titles("available", bob)).toEqual(["Alice public", "Bob private"]);
      expect([priv.id, pub.id]).toHaveLength(2);
    });

    it("searches title and description, ignoring case", async () => {
      await create(alice, { title: "Space trivia", description: "Planets and stars" });
      await create(alice, { title: "Cooking", description: "Pasta and SPACE food" });
      await create(alice, { title: "Sports", description: "Football" });
      const res = await call(app, "get", "/api/content/packs?scope=mine&q=space", alice);
      expect(res.body.total).toBe(2);
    });

    it("treats % and _ in the search as normal characters", async () => {
      await create(alice, { title: "Plain title" });
      await create(alice, { title: "100% fun" });
      const res = await call(app, "get", `/api/content/packs?scope=mine&q=${encodeURIComponent("%")}`, alice);
      expect(res.body.items.map((i: { title: string }) => i.title)).toEqual(["100% fun"]);
    });

    it("paginates and reports the total", async () => {
      for (let i = 1; i <= 5; i++) await create(alice, { title: `Pack number ${i}` });
      const page = await call(app, "get", "/api/content/packs?scope=mine&limit=2&offset=2", alice);
      expect(page.body).toMatchObject({ total: 5, limit: 2, offset: 2 });
      expect(page.body.items).toHaveLength(2);
      expect(page.body.items[0].questionCount).toBe(2);
      expect((await call(app, "get", "/api/content/packs?limit=500", alice)).status).toBe(400);
    });
  });

  describe("update and delete", () => {
    it("updates fields and replaces the questions", async () => {
      const pack = await create(alice);
      const res = await call(app, "put", `/api/content/packs/${pack.id}`, alice, {
        title: "Renamed pack",
        visibility: "public",
        questions: [question(7)],
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ title: "Renamed pack", visibility: "public", questionCount: 1 });
      expect(res.body.questions[0].text).toContain("Question 7");
    });

    it("keeps the questions when they are not sent", async () => {
      const pack = await create(alice);
      const res = await call(app, "put", `/api/content/packs/${pack.id}`, alice, { description: "New text" });
      expect(res.body.questionCount).toBe(2);
    });

    it("does not let a user who can see the pack change it", async () => {
      const pack = await create(alice, { visibility: "public" });
      const res = await call(app, "put", `/api/content/packs/${pack.id}`, bob, { title: "Hijacked" });
      expect(res.status).toBe(403);
      expect((await call(app, "put", `/api/content/packs/${pack.id}`, mod, { title: "Hijacked" })).status).toBe(403);
    });

    it("lets the owner and admins delete, but not other players", async () => {
      const pack = await create(alice, { visibility: "public" });
      expect((await call(app, "delete", `/api/content/packs/${pack.id}`, bob)).status).toBe(403);
      expect((await call(app, "delete", `/api/content/packs/${pack.id}`, boss)).status).toBe(204);
      const again = await create(alice);
      expect((await call(app, "delete", `/api/content/packs/${again.id}`, alice)).status).toBe(204);
      const { rows } = await pool!.query("SELECT count(*)::int AS n FROM questions");
      expect(rows[0].n).toBe(0);
    });
  });

  describe("sharing", () => {
    it("shares a private pack with a user, then removes the access", async () => {
      const pack = await create(alice);
      expect((await call(app, "post", `/api/content/packs/${pack.id}/shares`, alice, { userId: users.bob })).status).toBe(201);
      expect((await call(app, "post", `/api/content/packs/${pack.id}/shares`, alice, { userId: users.bob })).status).toBe(200);
      expect((await call(app, "get", `/api/content/packs/${pack.id}`, bob)).status).toBe(200);
      expect((await call(app, "get", `/api/content/packs/${pack.id}/shares`, alice)).body.items).toEqual([users.bob]);

      expect((await call(app, "delete", `/api/content/packs/${pack.id}/shares/${users.bob}`, alice)).status).toBe(204);
      expect((await call(app, "get", `/api/content/packs/${pack.id}`, bob)).status).toBe(404);
      expect((await call(app, "delete", `/api/content/packs/${pack.id}/shares/${users.bob}`, alice)).status).toBe(404);
    });

    it("is only for the owner and not with yourself", async () => {
      const pack = await create(alice, { visibility: "public" });
      expect((await call(app, "post", `/api/content/packs/${pack.id}/shares`, bob, { userId: users.carol })).status).toBe(403);
      expect((await call(app, "post", `/api/content/packs/${pack.id}/shares`, alice, { userId: users.alice })).status).toBe(400);
      expect((await call(app, "post", `/api/content/packs/${pack.id}/shares`, alice, {})).status).toBe(400);
    });
  });

  describe("rate limits", () => {
    it("limits how many packs a user can create per hour", async () => {
      const limited = createApp({ pool: pool!, issuer: ISSUER, getKey, writeLimits: { createPacks: 2, reports: 5 } });
      for (let i = 0; i < 2; i++) expect((await call(limited, "post", "/api/content/packs", alice, packBody())).status).toBe(201);
      const res = await call(limited, "post", "/api/content/packs", alice, packBody());
      expect(res.status).toBe(429);
      expect(res.headers["retry-after"]).toBeDefined();
      expect((await call(limited, "post", "/api/content/packs", bob, packBody())).status).toBe(201);
    });
  });
});
