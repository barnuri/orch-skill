import { stripAnsi } from "./ansi";

export type LineLevel = "error" | "warn" | "ok" | "info";

const ERROR = /\b(error|errors|fail(?:ed|ure|ing)?|fatal|exception|traceback|panic|denied|refused|timed? ?out|exit(?:ed)? (?:code|status) [1-9])\b/i;
const WARN = /\b(warn(?:ing)?|deprecated|retry(?:ing)?|skipp(?:ed|ing)|stale)\b/i;
const OK = /\b(ok|passed|success(?:ful(?:ly)?)?|done|complete[d]?)\b/i;

/** Severity of one log line, from its words (a log without colour codes still gets colour). */
export function lineLevel(line: string): LineLevel {
  const text = stripAnsi(line);
  if (ERROR.test(text)) {
    return "error";
  }
  if (WARN.test(text)) {
    return "warn";
  }
  if (OK.test(text) && text.length < 120) {
    return "ok";
  }
  return "info";
}

/** True when the text reads as Markdown: a heading, a fence, a list or a table, and no terminal colour codes. */
export function looksLikeMarkdown(text: string): boolean {
  if (text.includes("\x1b[")) {
    return false;
  }
  const lines = text.split("\n");
  const marks = lines.filter((l) => /^(#{1,6} |```|\s*[-*] |\s*\d+\. |\|.+\|$|> )/.test(l)).length;
  return marks >= 3 || /^#{1,3} /m.test(text);
}

export interface LogStats {
  lines: number;
  errors: number;
  warnings: number;
}

export function logStats(lines: readonly string[]): LogStats {
  let errors = 0;
  let warnings = 0;
  for (const line of lines) {
    const level = lineLevel(line);
    if (level === "error") {
      errors += 1;
    } else if (level === "warn") {
      warnings += 1;
    }
  }
  return { lines: lines.length, errors, warnings };
}
