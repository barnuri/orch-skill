import { describe, expect, test } from "bun:test";
import { lineLevel, logStats, looksLikeMarkdown } from "./log-lines";

describe("log lines", () => {
  test("levels come from words, also under colour codes", () => {
    expect(lineLevel("Error: boom")).toBe("error");
    expect(lineLevel("\x1b[31mexit code 2\x1b[0m")).toBe("error");
    expect(lineLevel("warning: deprecated flag")).toBe("warn");
    expect(lineLevel("all tests passed")).toBe("ok");
    expect(lineLevel("reading file")).toBe("info");
  });
  test("markdown is detected, coloured logs are not", () => {
    expect(looksLikeMarkdown("# Report\n\n- a\n- b\n")).toBe(true);
    expect(looksLikeMarkdown("\x1b[32m# not md\x1b[0m")).toBe(false);
    expect(looksLikeMarkdown("plain line\nanother")).toBe(false);
  });
  test("stats count errors and warnings", () => {
    expect(logStats(["ok", "failed x", "warn y", "fine"])).toEqual({ lines: 4, errors: 1, warnings: 1 });
  });
});
