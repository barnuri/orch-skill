import { test, expect, setDefaultTimeout } from "bun:test";
import { runHome, setNode } from "../core-gaps/common";
import { autoCleanup } from "../helpers";
import { boardColumn } from "../../../../src/shared/board/board-column";
setDefaultTimeout(120000);
autoCleanup();

// ST-2: `node retry --no-dispatch` (retryDispatchLocked) must clear per-attempt review/result/verification,
// keep history, hold and usage-independent fields, and a later failure must show as failed on the board.
test("node retry --no-dispatch clears review and result, keeps history", () => {
  const t = runHome();
  t.o("node", "update", "r1", "a", "running");
  setNode(t.home, "a", { hold: "keep-me", resumes: 1, session: "s1" });
  t.o("node", "update", "r1", "a", "error", "--error", "boom");
  setNode(t.home, "a", {
    reviewed: true, reviewed_at: "2026-01-01T00:00:00Z", reviewed_reason: "ok", unverified: true,
    handoff_reason: "stale", result_reason: "x", result: { verdict: "full", summary: "s", follow_up: "none", at: "x" },
  });
  expect(t.o("node", "retry", "r1", "a", "--no-dispatch").rc).toBe(0);
  const n = t.node("a");
  expect(n.status).toBe("waiting");
  for (const k of ["reviewed", "reviewed_at", "reviewed_reason", "result", "result_reason", "handoff_reason", "unverified"]) expect(n[k] ?? null).toBeNull();
  expect(n.hold).toBe("keep-me");
  expect(n.resumes).toBe(1);
  expect(n.attempts.length).toBe(1);
  expect(n.attempts[0].error).toBe("boom");
  expect(n.attempts[0].reviewed).toBe(true);
  expect(n.attempts[0].result.verdict).toBe("full");
  t.o("node", "update", "r1", "a", "running");
  t.o("node", "update", "r1", "a", "error", "--error", "boom2");
  expect(boardColumn({ node: t.node("a") } as any)).toBe("failed");
});
