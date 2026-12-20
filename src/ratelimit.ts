import type { RequestHandler } from "express";
import { HttpError } from "./http.js";

/** Fixed-window limiter per authenticated user. Enough to stop a script from flooding writes. */
export function createRateLimiter(options: { windowMs: number; max: number; now?: () => number }): RequestHandler & {
  reset: () => void;
} {
  const now = options.now ?? Date.now;
  const hits = new Map<string, { count: number; resetAt: number }>();

  const handler: RequestHandler = (req, res, next) => {
    const key = req.user?.id ?? req.ip ?? "anonymous";
    const t = now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + options.windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (hits.size > 10_000) {
      for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
    }
    if (entry.count > options.max) {
      res.setHeader("Retry-After", String(Math.ceil((entry.resetAt - t) / 1000)));
      next(new HttpError(429, "rate_limited", "Too many requests, try again later"));
      return;
    }
    next();
  };
  return Object.assign(handler, { reset: () => hits.clear() });
}
