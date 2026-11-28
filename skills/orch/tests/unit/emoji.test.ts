import { describe, expect, test } from "bun:test";
import { KIND_EMOJI, STATUS_EMOJI, formatTitle, statusEmoji } from "../../core/emoji";
import * as sharedEmoji from "../../../../src/shared/emoji";

describe("CLI emoji", () => {
  test("matches the shared source maps", () => {
    expect(STATUS_EMOJI).toEqual(sharedEmoji.STATUS_EMOJI);
    expect(KIND_EMOJI).toEqual(sharedEmoji.KIND_EMOJI);
  });

  test("uses the question status for user input waits", () => {
    expect(statusEmoji("needs-user")).toBe("❓");
    expect(statusEmoji("question")).toBe("❓");
  });

  test("falls back for unknown status values", () => {
    expect(statusEmoji("future-status")).toBe("⚪");
  });

  test("formats a title", () => {
    expect(formatTitle({ status: "done", kind: "run", name: "release", message: "finished" }))
      .toBe("🟢 🏃 release: finished");
  });
});
