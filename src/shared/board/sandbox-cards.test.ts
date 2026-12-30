import { expect, test } from "bun:test";
import { sandboxCards } from "./sandbox-cards";

test("maps tasks to cards", () => {
  const [a, b] = sandboxCards("local", "Mac", [
    { id: "1", repo: "o/r", issue: 5, issue_url: "u", state: "pr-open", pr_url: "p", started: "2026-12-17T10:00:00Z", updated: "2026-12-17T10:05:00Z" },
    { id: "2", repo: "o/r", state: "waiting-quota", reason: "quota" },
  ], 0);
  expect(a?.column).toBe("needs-me");
  expect(a?.duration_ms).toBe(300_000);
  expect(a?.label).toBe("issue o/r#5");
  expect(a?.source).toBe("sandbox");
  expect(b?.column).toBe("stalled");
  expect(b?.duration_ms).toBeNull();
});

test("one card per parent: attempts named in attempt_history fold in, unrelated and failed tasks stay", () => {
  const h = (id: string) => ({ task_id: id, attempt: 1, source: "s", state: "failed", started: null, updated: "u", reason: "r" });
  const cards = sandboxCards("local", "Mac", [
    { id: "a1", repo: "o/r", state: "failed", reason: "real error" },
    { id: "p", repo: "o/r", state: "running", attempt_history: [h("a1")] },
    { id: "other", repo: "o/r", state: "failed", reason: "own" },
  ], 0);
  expect(cards.map((c) => c.id)).toEqual(["p", "other"]);
  expect(sandboxCards("local", "Mac", [{ id: "a1", repo: "o/r", state: "failed" }], 0)).toHaveLength(1);
});

import { foldAttempts } from "./sandbox-cards";
test("foldAttempts keeps filters and counts on folded rows only", () => {
  const rows = [{ id: "c", state: "failed" }, { id: "p", state: "running", attempt_history: [{ task_id: "c" }] }, { id: "o", state: "failed" }];
  const f = foldAttempts(rows);
  expect(f.map((r) => r.id)).toEqual(["p", "o"]);
  expect(f.filter((r) => r.state === "failed")).toHaveLength(1);
});

test("closed sandbox tasks never become failures or review cards on either API", () => {
  const cards = sandboxCards("local", "Mac", [
    { id: "old", repo: "o/r", state: "failed", dismissed: { by: "owner", at: "yesterday" } },
    { id: "new", repo: "o/r", state: "dismissed", reason: "error", pr_url: "p" },
    { id: "rejected", repo: "o/r", state: "rejected" },
    { id: "failure", repo: "o/r", state: "failed", dismissed: null },
  ]);
  expect(cards.map((card) => card.status)).toEqual(["dismissed", "dismissed", "rejected", "failed"]);
  expect(cards.map((card) => card.column)).toEqual(["cancelled", "cancelled", "cancelled", "failed"]);
  expect(cards.filter((card) => card.failure_id).map((card) => card.id)).toEqual(["failure"]);
});
