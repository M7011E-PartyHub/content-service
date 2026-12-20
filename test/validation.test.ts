import { describe, expect, it } from "vitest";
import { HttpError } from "../src/http.js";
import { createPackSchema, listQuerySchema, parse, questionSchema, reportSchema, updatePackSchema } from "../src/validation.js";
import { question } from "./helpers.js";

describe("pack validation", () => {
  it("applies defaults", () => {
    const pack = parse(createPackSchema, { title: "Hello pack" });
    expect(pack).toMatchObject({ description: "", language: "en", visibility: "private", questions: [] });
  });

  it("sanitises text while parsing", () => {
    const pack = parse(createPackSchema, { title: "<b>Great</b> pack", description: "<script>x</script>fun" });
    expect(pack.title).toBe("Great pack");
    expect(pack.description).toBe("fun");
  });

  it.each([
    ["short title", { title: "ab" }],
    ["title that is only markup", { title: "<b></b>" }],
    ["long title", { title: "x".repeat(81) }],
    ["unknown language", { title: "Valid", language: "xx" }],
    ["unknown field", { title: "Valid", ownerId: "someone-else" }],
    ["too many questions", { title: "Valid", questions: Array.from({ length: 51 }, (_, i) => question(i + 1)) }],
  ])("rejects %s", (_name, body) => {
    expect(() => parse(createPackSchema, body)).toThrow(HttpError);
  });

  it("returns every problem with its path", () => {
    try {
      parse(createPackSchema, { title: "a", questions: [{ text: "", options: ["x"], correctIndex: 9 }] });
      expect.unreachable();
    } catch (err) {
      const details = (err as HttpError).details as { path: string }[];
      expect(details.map((d) => d.path)).toContain("title");
      expect(details.map((d) => d.path)).toContain("questions.0.text");
    }
  });

  it("needs at least one field to update", () => {
    expect(() => parse(updatePackSchema, {})).toThrow(HttpError);
    expect(parse(updatePackSchema, { visibility: "public" })).toEqual({ visibility: "public" });
  });
});

describe("question validation", () => {
  it("accepts two to four options", () => {
    expect(questionSchema.safeParse(question()).success).toBe(true);
    expect(questionSchema.safeParse({ ...question(), options: ["a"] }).success).toBe(false);
    expect(questionSchema.safeParse({ ...question(), options: ["a", "b", "c", "d", "e"] }).success).toBe(false);
  });

  it("requires correctIndex to point to an option", () => {
    expect(questionSchema.safeParse({ ...question(), options: ["a", "b"], correctIndex: 2 }).success).toBe(false);
  });

  it("rejects repeated options, ignoring case", () => {
    expect(questionSchema.safeParse({ ...question(), options: ["Yes", "yes"] }).success).toBe(false);
  });

  it("limits the time per question", () => {
    expect(questionSchema.safeParse({ ...question(), timeLimitSeconds: 4 }).success).toBe(false);
    expect(questionSchema.safeParse({ ...question(), timeLimitSeconds: 121 }).success).toBe(false);
  });
});

describe("other schemas", () => {
  it("lists with defaults and rejects a huge page size", () => {
    expect(parse(listQuerySchema, {})).toEqual({ scope: "available", limit: 20, offset: 0 });
    expect(() => parse(listQuerySchema, { limit: "1000" })).toThrow(HttpError);
    expect(() => parse(listQuerySchema, { scope: "everyone" })).toThrow(HttpError);
  });

  it("only accepts known report reasons", () => {
    expect(parse(reportSchema, { reason: "spam" }).details).toBe("");
    expect(() => parse(reportSchema, { reason: "i dislike it" })).toThrow(HttpError);
  });
});
