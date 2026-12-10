import { describe, expect, test } from "bun:test";
import type { MemoryEntry } from "../../shared/types/memory-entry";
import { leaderboard, totalRate, weeklyOutcomes } from "./learning-logic";

interface PolicyMemoryEntry extends MemoryEntry {
  data_policy?: string;
  evidence?: Record<string, unknown>;
}

function entry(overrides: Partial<PolicyMemoryEntry> = {}): PolicyMemoryEntry {
  return {
    ts: "2026-12-09T12:00:00.000Z",
    task_kind: "bug-fix",
    profile: "opencode-hub",
    harness: "opencode",
    model: "model-a",
    outcome: "success",
    data_policy: "may-train",
    ...overrides,
  };
}

describe("learning analytics", () => {
  test("filters by data policy without treating it as a routing block", () => {
    const entries = [
      entry({ outcome: "success", data_policy: "no-train" }),
      entry({ outcome: "failure", data_policy: "may-train" }),
      entry({ outcome: "success", data_policy: undefined, evidence: { data_policy: "unknown" } }),
    ];
    expect(totalRate(entries, "all")).toEqual({ total: 3, success: 2, rate: 67 });
    expect(totalRate(entries, "no-train")).toEqual({ total: 1, success: 1, rate: 100 });
    expect(totalRate(entries, "may-train")).toEqual({ total: 2, success: 1, rate: 50 });
  });

  test("groups weekly success by UTC Monday and ignores invalid timestamps", () => {
    const weeks = weeklyOutcomes([
      entry({ ts: "2026-12-07T00:00:00.000Z", outcome: "success" }),
      entry({ ts: "2026-12-09T00:00:00.000Z", outcome: "failure" }),
      entry({ ts: "not-a-date", outcome: "success" }),
    ], "all", new Date("2026-12-10T16:00:00.000Z"));
    expect(weeks).toHaveLength(6);
    expect(weeks.at(-1)).toEqual({ key: "2026-12-07", label: "07 Dec", total: 2, success: 1, rate: 50 });
  });

  test("ranks task kind, harness, model and policy by rate then sample size", () => {
    const rows = leaderboard([
      entry({ task_kind: "tests", harness: "opencode", model: "a", outcome: "success" }),
      entry({ task_kind: "tests", harness: "opencode", model: "a", outcome: "failure" }),
      entry({ task_kind: "tests", harness: "pi", model: "b", outcome: "success", data_policy: "no-train" }),
      entry({ task_kind: "ui", harness: "pi", model: "b", outcome: "success" }),
      entry({ task_kind: "ui", harness: "pi", model: "b", outcome: "success" }),
    ], "all");
    expect(rows[0]).toMatchObject({ taskKind: "ui", harness: "pi", model: "b", total: 2, rate: 100 });
    expect(rows.some((row) => row.policy === "no-train" && row.rate === 100)).toBe(true);
  });
});
