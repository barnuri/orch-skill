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
