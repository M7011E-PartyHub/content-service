import express, { type Express } from "express";
import swaggerUi from "swagger-ui-express";
import type { JWTVerifyGetKey } from "jose";
import { authenticate } from "./auth.js";
import type { Pool } from "./db/pool.js";
import { errorHandler, notFoundHandler } from "./http.js";
import { openApiDocument } from "./openapi.js";
import { createRateLimiter } from "./ratelimit.js";
import { packRoutes } from "./routes/packs.js";
import { reportRoutes } from "./routes/reports.js";

export interface AppOptions {
  pool: Pool;
  issuer: string;
  getKey: JWTVerifyGetKey;
  autoHideReports?: number;
  /** Writes allowed per user and hour. Tests raise it. */
  writeLimits?: { createPacks: number; reports: number };
}

export function createApp(options: AppOptions): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // behind Traefik

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/health", async (_req, res) => {
    try {
      await options.pool.query("SELECT 1");
      res.json({ status: "ok", service: "content-service" });
    } catch {
      res.status(503).json({ status: "unavailable", service: "content-service" });
    }
  });

  app.get("/api/content/openapi.json", (_req, res) => void res.json(openApiDocument));
  app.use("/api/content/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));

  const limits = options.writeLimits ?? { createPacks: 30, reports: 10 };
  const hour = 60 * 60 * 1000;
  const api = express.Router();
  api.use(express.json({ limit: "200kb" }));
  api.use(authenticate({ issuer: options.issuer, getKey: options.getKey }));
  api.use(
    packRoutes({
      pool: options.pool,
      autoHideReports: options.autoHideReports ?? 3,
      createLimiter: createRateLimiter({ windowMs: hour, max: limits.createPacks }),
      reportLimiter: createRateLimiter({ windowMs: hour, max: limits.reports }),
    }),
  );
  api.use(reportRoutes(options.pool));
  app.use("/api/content", api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
