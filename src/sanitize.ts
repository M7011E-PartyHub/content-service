/**
 * Input sanitising (REQ21, XSS). This is the second line of defence: the React frontend
 * renders every value as text, so it is escaped on output too.
 *
 * Plain-text fields never keep markup, control characters or invisible text-direction marks.
 */

const BLOCKS = /<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const COMMENTS = /<!--[\s\S]*?-->/g;
const TAGS = /<\/?[a-zA-Z!?][^>]*>/g;
const LONE_OPEN = /<(?=[a-zA-Z/!?])/g;
// C0 controls (except tab/newline/carriage return), DEL, zero-width and bidi override characters
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁠-⁩﻿]/g;

export function sanitizeText(input: string, options: { multiline?: boolean } = {}): string {
  let s = input.normalize("NFKC");
  s = s.replace(INVISIBLE, "");
  // Run twice so nested tricks like "<scr<script></script>ipt>" do not survive.
  for (let i = 0; i < 2; i++) {
    s = s.replace(BLOCKS, "").replace(COMMENTS, "").replace(TAGS, "");
  }
  s = s.replace(LONE_OPEN, "");
  if (options.multiline) {
    s = s
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n");
  } else {
    s = s.replace(/\s+/g, " ");
  }
  return s.trim();
}
