import { describe, expect, test } from "bun:test";
import * as cliEmoji from "../../skills/orch/core/emoji";
import {
  KIND_EMOJI,
  STATUS_EMOJI,
  formatTitle,
  kindEmoji,
  statusEmoji,
} from "./emoji";

describe("emoji", () => {
  test("keeps the shared and CLI maps equal", () => {
    expect(cliEmoji.STATUS_EMOJI).toEqual(STATUS_EMOJI);
    expect(cliEmoji.KIND_EMOJI).toEqual(KIND_EMOJI);
  });

  test("maps every status", () => {
    expect(STATUS_EMOJI).toEqual({
      waiting: "⚪",
      running: "🔵",
      done: "🟢",
      error: "🔴",
      stale: "🟠",
      "needs-user": "❓",
      question: "❓",
      held: "⏸️",
      skipped: "⚫",
      stopped: "⚫",
      cancelled: "⚫",
      covered: "⚫",
    });
  });

  test("maps user-blocked nodes, asks, and waiting chat turns to question", () => {
    expect(statusEmoji("needs-user")).toBe("❓");
    expect(statusEmoji("question")).toBe("❓");
  });

  test("maps every kind", () => {
    expect(KIND_EMOJI).toEqual({ run: "🏃", node: "🧩", task: "✅", chat: "💬" });
  });

  test("falls back for unknown status and kind values", () => {
    expect(statusEmoji("unknown")).toBe("⚪");
    expect(kindEmoji("unknown")).toBe("✅");
  });

  test("formats notification titles", () => {
    expect(formatTitle({ status: "running", kind: "node", name: "tests", message: "running checks" }))
      .toBe("🔵 🧩 tests: running checks");
    expect(cliEmoji.formatTitle({ status: "question", kind: "chat", name: "support", message: "answer needed" }))
      .toBe("❓ 💬 support: answer needed");
  });
});
