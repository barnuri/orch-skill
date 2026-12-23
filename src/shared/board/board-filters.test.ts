import { describe, expect, test } from "bun:test";
import type { BoardCard } from "../dto/board";
import { applyFilters, hasIssue, hasPr, type LinkFilter } from "./board-filters";

const c = (source: BoardCard["source"], pr: string | null, issue: string | null): BoardCard => ({ id: "i", source, group: "g", group_title: "g", label: "l", summary: "", column: "open", status: "x", duration_ms: null, issue_url: issue, pr_url: pr, pr_state: "unknown", updated: null });
const P = "https://github.com/a/b/pull/1", I = "https://github.com/a/b/issues/2";
const cards = [c("run", P, I), c("run", P, null), c("sandbox", null, I), c("sandbox", null, null), c("run-card", null, null)];

describe("filters", () => {
  const opts: LinkFilter[] = ["all", "has", "none"];
  for (const pr of opts) for (const issue of opts) test(`pr ${pr} issue ${issue}`, () => {
    const out = applyFilters(cards, { source: "all", pr, issue });
    const want = cards.filter((x) => (pr === "all" || hasPr(x) === (pr === "has")) && (issue === "all" || hasIssue(x) === (issue === "has")));
    expect(out).toEqual(want);
  });
  test("detection per card type", () => {
    expect(cards.map(hasPr)).toEqual([true, true, false, false, false]);
    expect(cards.map(hasIssue)).toEqual([true, false, true, false, false]);
    expect(hasPr({ pr_url: "" })).toBe(false);
  });
  test("source filter", () => {
    expect(applyFilters(cards, { source: "run-card", pr: "all", issue: "all" }).length).toBe(1);
    expect(applyFilters(cards, { source: "run", pr: "all", issue: "all" }).length).toBe(2);
    expect(applyFilters(cards, { source: "sandbox", pr: "none", issue: "has" }).length).toBe(1);
  });
  test("test repo cards hide unless shown", () => {
    const t = { ...c("sandbox", null, null), test_repo: true };
    expect(applyFilters([t, cards[3]!], { source: "all", pr: "all", issue: "all" }, false).length).toBe(1);
    expect(applyFilters([t, cards[3]!], { source: "all", pr: "all", issue: "all" }).length).toBe(2);
  });
});

import { matchesDoneAge } from "./board-filters";
test("done age boundary, unknown dates, non-done", () => {
  const now = Date.parse("2026-12-23T00:00:00Z");
  const d = (updated: string | null, column = "done") => ({ column, updated }) as never;
  expect(matchesDoneAge(d("2026-12-16T00:00:00Z"), "7d", now)).toBe(true);
  expect(matchesDoneAge(d("2026-12-15T23:59:59Z"), "7d", now)).toBe(false);
  expect(matchesDoneAge(d(null), "24h", now)).toBe(true);
  expect(matchesDoneAge(d("junk"), "24h", now)).toBe(true);
  expect(matchesDoneAge(d("2020-01-01T00:00:00Z", "failed"), "24h", now)).toBe(true);
  expect(matchesDoneAge(d("2020-01-01T00:00:00Z"), "all", now)).toBe(true);
});
