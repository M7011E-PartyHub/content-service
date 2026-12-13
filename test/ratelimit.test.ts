import { describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { createRateLimiter } from "../src/ratelimit.js";

const run = (limiter: ReturnType<typeof createRateLimiter>, id: string) => {
  const next = vi.fn();
  const res = { setHeader: vi.fn() } as unknown as Response;
  limiter({ user: { id, roles: [] } } as unknown as Request, res, next);
  return { error: next.mock.calls[0]?.[0] as { status: number } | undefined, res };
};

describe("rate limiter", () => {
  it("blocks after the maximum and sets Retry-After", () => {
    let t = 0;
    const limiter = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
    expect(run(limiter, "a").error).toBeUndefined();
    expect(run(limiter, "a").error).toBeUndefined();
    const blocked = run(limiter, "a");
    expect(blocked.error?.status).toBe(429);
    expect(blocked.res.setHeader).toHaveBeenCalledWith("Retry-After", "1");
  });

  it("counts every user separately and starts a new window later", () => {
    let t = 0;
    const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => t });
    expect(run(limiter, "a").error).toBeUndefined();
    expect(run(limiter, "b").error).toBeUndefined();
    expect(run(limiter, "a").error?.status).toBe(429);
    t = 1001;
    expect(run(limiter, "a").error).toBeUndefined();
  });
});
