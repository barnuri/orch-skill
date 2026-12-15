import { describe, expect, test } from "bun:test";
import { EMPTY_RESULT_FILTERS, ciBadge, emptyMeaning, emptyTitle, originHref, parseResultsHash, resultsHash, resultsQuery, sizeLabel, weekStartDay } from "./results-view";

describe("results hash", () => {
  test("tabs and filters survive a round trip", () => {
    const view = { kind: "commits" as const, filters: { repo: "o/a", source: "gemini", from: "2026-12-01", to: "2026-12-09", q: "fix cache", test: "only" as const } };
    expect(parseResultsHash(resultsHash(view))).toEqual(view);
    expect(resultsHash({ kind: "prs", filters: EMPTY_RESULT_FILTERS })).toBe("#/sandbox/results");
    expect(resultsHash({ kind: "closed", filters: EMPTY_RESULT_FILTERS })).toBe("#/sandbox/results/closed");
  });
  test("unknown tab and bad dates fall back", () => {
    expect(parseResultsHash("#/sandbox/results/bogus?from=yesterday")).toEqual({ kind: "prs", filters: EMPTY_RESULT_FILTERS });
  });
  test("the request carries only active filters and the cursor", () => {
    expect(resultsQuery({ kind: "prs", filters: EMPTY_RESULT_FILTERS }, 0)).toEqual({ kind: "prs" });
    expect(resultsQuery({ kind: "closed", filters: { ...EMPTY_RESULT_FILTERS, repo: "o/a", q: " x " } }, 30)).toEqual({ kind: "closed", repo: "o/a", q: "x", cursor: 30 });
  });
});

describe("labels", () => {
  test("empty states say exactly what they mean", () => {
    expect(emptyTitle("commits", false)).toBe("Nothing merged yet");
    expect(emptyMeaning("commits", false)).toContain("never pushes to a default branch");
    expect(emptyTitle("prs", true)).toBe("Nothing matches these filters");
  });
  test("size and tests", () => {
    expect(sizeLabel({ size: { additions: 12, deletions: 3, files: 1 } })).toBe("+12 −3 · 1 file");
    expect(sizeLabel({ size: null })).toBe("size unknown");
    expect(ciBadge({ ci: "unknown", tests_passed: null }).label).toBe("tests unverified");
    expect(ciBadge({ ci: "unknown", tests_passed: true }).label).toBe("worker tests passed");
    expect(ciBadge({ ci: "failing", tests_passed: true }).tone).toBe("error");
  });
  test("origin links to the task or the chat", () => {
    expect(originHref({ origin: { kind: "task", task_id: "t1", chat_id: null } })).toBe("#/sandbox/tasks?task=t1");
    expect(originHref({ origin: { kind: "chat", task_id: "t1", chat_id: "abcd1234" } })).toBe("#/sandbox/chat?chat=abcd1234");
  });
  test("the week starts six days back", () => {
    expect(weekStartDay(new Date(2026, 11, 15))).toBe("2026-12-09");
  });
});
