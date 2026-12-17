import { describe, expect, test } from "bun:test";
import { denyCandidates, fmtMs, leaderboard, sinceOf, sortRows } from "./stats-view";
import type { SandboxStatsRow } from "../../../shared/dto/sandbox";
import { SandboxStatsSchema } from "../../../shared/dto/sandbox";
import { SANDBOX_LINKS, parseRoute } from "../../router/route";

const spread = (m: number | null) => ({ median: m, p90: m });
const row = (key: string, tasks: number, succeeded: number, ms: number | null = 1000): SandboxStatsRow => ({
  key, tasks, attempts: tasks, succeeded, prOpened: succeeded, merged: 0, successRate: tasks === 0 ? null : succeeded / tasks,
  failures: { quota: 0, no_changes: 0, timeout: 0, harness_error: tasks - succeeded, rejected: 0 },
  attemptMs: spread(ms), successMs: spread(ms), timeToPrMs: spread(null), tokensIn: 0, tokensOut: 0, lastUsed: null,
});

describe("stats view", () => {
  test("leaderboard needs the minimum task count, then ranks by rate then median", () => {
    const top = leaderboard([row("few", 1, 1), row("slow", 10, 9, 5000), row("fast", 10, 9, 100), row("best", 4, 4, 9000), row("bad", 10, 0)]);
    expect(top.map((r) => r.key)).toEqual(["best", "fast", "slow"]);
  });
  test("deny candidates are models that rarely succeed", () => {
    expect(denyCandidates([row("a", 10, 0), row("b", 10, 9), row("c", 2, 0)]).map((r) => r.key)).toEqual(["a"]);
  });
  test("sorting puts missing values last in both directions", () => {
    const rows = [row("a", 1, 1, null), row("b", 1, 1, 50), row("c", 1, 1, 10)];
    expect(sortRows(rows, { key: "median", desc: false }).map((r) => r.key)).toEqual(["c", "b", "a"]);
    expect(sortRows(rows, { key: "median", desc: true }).map((r) => r.key)).toEqual(["b", "c", "a"]);
  });
  test("range and duration formatting", () => {
    expect(sinceOf("all", 0)).toBeNull();
    expect(sinceOf("24h", Date.parse("2026-12-17T12:00:00Z"))).toBe("2026-12-16T12:00:00.000Z");
    expect(fmtMs(90_000)).toBe("1 m 30 s");
    expect(fmtMs(null)).toBe("—");
  });
  test("the Stats tab is routed", () => {
    expect(SANDBOX_LINKS.some((l) => l.screen === "stats")).toBe(true);
    expect(parseRoute("#/sandbox/stats")).toMatchObject({ screen: "stats" });
  });
  test("the dispatcher fixture parses", async () => {
    const text = await Bun.file(new URL("../../../server/sandbox/contract/stats-empty.json", import.meta.url)).text();
    expect(SandboxStatsSchema.parse(JSON.parse(text)).totals.tasks).toBe(0);
  });
});
