import { describe, expect, it } from "vitest";
import { sanitizeText } from "../src/sanitize.js";

describe("sanitizeText", () => {
  it("keeps normal text unchanged", () => {
    expect(sanitizeText("Who directed Jaws?")).toBe("Who directed Jaws?");
  });

  it.each([
    ["<script>alert(1)</script>Hello", "Hello"],
    ["<b>bold</b> text", "bold text"],
    ['<img src=x onerror="alert(1)">Cat', "Cat"],
    ["<a href='javascript:alert(1)'>click</a>", "click"],
    ["<style>body{display:none}</style>Safe", "Safe"],
    ["<iframe src='//evil'></iframe>Frame", "Frame"],
    ["Hi<!-- hidden -->there", "Hithere"],
    ["<scr<script></script>ipt>alert(1)</scr<script></script>ipt>", "alert(1)"],
    ["<svg/onload=alert(1)>", ""],
  ])("removes markup from %j", (input, expected) => {
    const out = sanitizeText(input);
    expect(out).toBe(expected);
    expect(out).not.toMatch(/<[a-z!/]/i);
  });

  it("removes an unfinished tag opener", () => {
    expect(sanitizeText("2 <script src=//evil")).toBe("2 script src=//evil");
  });

  it("keeps maths such as 3 < 5 and 7 > 2", () => {
    expect(sanitizeText("Is 3 < 5 and 7 > 2?")).toBe("Is 3 < 5 and 7 > 2?");
  });

  it("removes control, zero-width and bidi override characters", () => {
    expect(sanitizeText("a\u0000b​c‮d\u0007e")).toBe("abcde");
  });

  it("collapses whitespace on one line fields", () => {
    expect(sanitizeText("  a \n\t b   c  ")).toBe("a b c");
  });

  it("keeps line breaks in multiline fields but limits blank lines", () => {
    expect(sanitizeText("line 1\r\n\r\n\r\n\r\nline  2", { multiline: true })).toBe("line 1\n\nline 2");
  });

  it("normalises look-alike forms (NFKC) so full-width tags do not slip through", () => {
    expect(sanitizeText("\uFF1Cscript\uFF1Ealert(1)\uFF1C/script\uFF1E")).toBe("");
    expect(sanitizeText("\uFF1Cb\uFF1Ebold\uFF1C/b\uFF1E")).toBe("bold");
  });
});
