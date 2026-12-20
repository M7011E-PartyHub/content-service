import type { ErrorRequestHandler, RequestHandler } from "express";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new HttpError(404, "not_found", `No route for ${req.method} ${req.path}`));
};

// Every error leaves the service in the same shape: { error: { code, message, details? } }
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
    return;
  }
  const status = (err as { status?: number })?.status;
  const type = (err as { type?: string })?.type;
  if (type === "entity.parse.failed") {
    res.status(400).json({ error: { code: "invalid_json", message: "Request body is not valid JSON" } });
    return;
  }
  if (type === "entity.too.large" || status === 413) {
    res.status(413).json({ error: { code: "too_large", message: "Request body is too large" } });
    return;
  }
  console.error(JSON.stringify({ level: "error", msg: "unhandled error", error: String((err as Error)?.message ?? err) }));
  res.status(500).json({ error: { code: "internal_error", message: "Internal server error" } });
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireUuid(value: string | undefined, what = "id"): string {
  if (!value || !UUID.test(value)) throw new HttpError(400, "invalid_id", `${what} must be a UUID`);
  return value;
}
