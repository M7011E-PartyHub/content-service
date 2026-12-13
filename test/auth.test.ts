import { describe, expect, it } from "vitest";
import type { Pool } from "../src/db/pool.js";
import { createApp } from "../src/app.js";
import { ISSUER, call, getKey, packBody, token, tokens, users } from "./helpers.js";

// These requests are stopped before any database access, so a pool that always fails is enough.
const brokenPool = { query: async () => Promise.reject(new Error("db down")) } as unknown as Pool;
const app = createApp({ pool: brokenPool, issuer: ISSUER, getKey });

describe("authentication", () => {
  it("answers /health without a token, and 503 when the database is down", async () => {
    const res = await call(app, "get", "/health");
    expect(res.status).toBe(503);
    expect(res.body.status).toBe("unavailable");
  });

  it("serves Swagger UI and the OpenAPI document without a token", async () => {
    expect((await call(app, "get", "/api/content/docs/")).status).toBe(200);
    const spec = await call(app, "get", "/api/content/openapi.json");
    expect(spec.status).toBe(200);
    expect(spec.body.paths["/api/content/packs"]).toBeDefined();
  });

  it("rejects a request without token", async () => {
    const res = await call(app, "get", "/api/content/packs");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("unauthorized");
  });

  it.each([
    ["not a bearer header", "Basic abc"],
    ["garbage", "Bearer not.a.jwt"],
  ])("rejects %s", async (_n, header) => {
    const res = await call(app, "get", "/api/content/packs").set("Authorization", header);
    expect(res.status).toBe(401);
  });

  it("rejects a token from another issuer", async () => {
    const t = await token(users.alice, ["player"], { issuer: "http://evil.example/realms/partyhub" });
    expect((await call(app, "get", "/api/content/packs", t)).status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const t = await token(users.alice, ["player"], { expiresIn: "-1m" });
    expect((await call(app, "get", "/api/content/packs", t)).status).toBe(401);
  });

  it("rejects a token signed with another key", async () => {
    const t = await token(users.alice, ["player"], { wrongKey: true });
    expect((await call(app, "get", "/api/content/packs", t)).status).toBe(401);
  });

  it("rejects an unsigned (alg none) token", async () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const forged = `${b64({ alg: "none" })}.${b64({ sub: users.boss, iss: ISSUER, realm_access: { roles: ["admin"] } })}.`;
    expect((await call(app, "get", "/api/content/packs", forged)).status).toBe(401);
  });
});

describe("authorization", () => {
  it("lets guests read but not create", async () => {
    const res = await call(app, "post", "/api/content/packs", await tokens.guest(), packBody());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("forbidden");
  });

  it("keeps the report queue for moderators and admins", async () => {
    expect((await call(app, "get", "/api/content/reports", await tokens.alice())).status).toBe(403);
    expect((await call(app, "get", "/api/content/reports", await tokens.host())).status).toBe(403);
  });

  it("returns JSON for unknown routes and broken JSON", async () => {
    const t = await tokens.alice();
    expect((await call(app, "get", "/api/content/nope", t)).body.error.code).toBe("not_found");
    const bad = await call(app, "post", "/api/content/packs", t).set("Content-Type", "application/json").send("{oops");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_json");
  });
});
