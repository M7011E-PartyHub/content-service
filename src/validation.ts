import { z } from "zod";
import { HttpError } from "./http.js";
import { sanitizeText } from "./sanitize.js";

const text = (min: number, max: number, opts: { multiline?: boolean } = {}) =>
  z
    .string()
    .max(max * 4, "too long") // reject huge input before sanitising
    .transform((v) => sanitizeText(v, opts))
    .pipe(z.string().min(min, `must have at least ${min} characters`).max(max, `must have at most ${max} characters`));

export const questionSchema = z
  .object({
    text: text(1, 300),
    options: z.array(text(1, 100)).min(2).max(4),
    correctIndex: z.number().int().min(0).max(3),
    timeLimitSeconds: z.number().int().min(5).max(120).default(20),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.correctIndex >= q.options.length) {
      ctx.addIssue({ code: "custom", path: ["correctIndex"], message: "must point to one of the options" });
    }
    if (new Set(q.options.map((o) => o.toLowerCase())).size !== q.options.length) {
      ctx.addIssue({ code: "custom", path: ["options"], message: "options must be different from each other" });
    }
  });

export const MAX_QUESTIONS = 50;

export const createPackSchema = z
  .object({
    title: text(3, 80),
    description: text(0, 500, { multiline: true }).default(""),
    language: z.enum(["en", "es", "sv"]).default("en"),
    visibility: z.enum(["private", "public"]).default("private"),
    questions: z.array(questionSchema).max(MAX_QUESTIONS).default([]),
  })
  .strict();

export const updatePackSchema = z
  .object({
    title: text(3, 80).optional(),
    description: text(0, 500, { multiline: true }).optional(),
    language: z.enum(["en", "es", "sv"]).optional(),
    visibility: z.enum(["private", "public"]).optional(),
    questions: z.array(questionSchema).max(MAX_QUESTIONS).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "at least one field is required");

export const shareSchema = z.object({ userId: z.string().trim().min(1).max(100) }).strict();

export const REPORT_REASONS = ["inappropriate", "spam", "copyright", "incorrect", "other"] as const;

export const reportSchema = z
  .object({
    reason: z.enum(REPORT_REASONS),
    details: text(0, 500, { multiline: true }).default(""),
  })
  .strict();

export const resolveSchema = z
  .object({
    action: z.enum(["dismiss", "hide", "delete"]),
    note: text(0, 500, { multiline: true }).default(""),
  })
  .strict();

export const noteSchema = z.object({ note: text(0, 500, { multiline: true }).default("") }).strict();

export const listQuerySchema = z.object({
  scope: z.enum(["available", "mine", "public", "shared"]).default("available"),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export const reportListQuerySchema = z.object({
  status: z.enum(["open", "resolved", "dismissed"]).default("open"),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    throw new HttpError(
      400,
      "validation_error",
      "Request validation failed",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}
