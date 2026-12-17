import type { SandboxStatsRow } from "../../../shared/dto/sandbox";

/** A stats row from the Sandbox dispatcher or from orch runs: failures are keyed by cause. */
export type StatsRow = Omit<SandboxStatsRow, "failures"> & { readonly failures: Readonly<Record<string, number>>; readonly costUsd?: number };

export const MIN_TASKS = 3;
export type SortKey = "key" | "tasks" | "successRate" | "median" | "p90" | "failures" | "lastUsed";
export interface Sort { readonly key: SortKey; readonly desc: boolean }

export const RANGES = [{ value: "24h", label: "24 h" }, { value: "7d", label: "7 d" }, { value: "30d", label: "30 d" }, { value: "all", label: "All" }];
export const KINDS = [{ value: "all", label: "All kinds" }, { value: "task", label: "Tasks" }, { value: "matrix", label: "Matrix" }, { value: "split", label: "Split" }];

const HOURS: Record<string, number> = { "24h": 24, "7d": 168, "30d": 720 };
export function sinceOf(range: string, now: number): string | null {
  const hours = HOURS[range];
  if (hours === undefined) return null;
  // Round to the minute so the query key stays stable between refreshes.
  return new Date(Math.floor((now - hours * 3_600_000) / 60_000) * 60_000).toISOString();
}

export function failureTotal(row: StatsRow): number {
  return Object.values(row.failures).reduce((a, b) => a + b, 0);
}

/** Top performers: enough tasks, then highest success rate, then lowest median attempt time. */
export function leaderboard(rows: readonly StatsRow[], minTasks = MIN_TASKS, limit = 5): StatsRow[] {
  return rows
    .filter((r) => r.tasks >= minTasks && r.successRate !== null && r.succeeded > 0)
    .sort((a, b) => (b.successRate ?? 0) - (a.successRate ?? 0) || (a.successMs.median ?? Infinity) - (b.successMs.median ?? Infinity) || b.tasks - a.tasks)
    .slice(0, limit);
}

/** Models that fail often: enough tasks, none or under a fifth succeeded. Candidates for the Smart Auto deny list. */
export function denyCandidates(rows: readonly StatsRow[], minTasks = MIN_TASKS): StatsRow[] {
  return rows.filter((r) => r.tasks >= minTasks && (r.successRate ?? 1) < 0.2).sort((a, b) => b.tasks - a.tasks);
}

function valueOf(row: StatsRow, key: SortKey): number | string | null {
  switch (key) {
    case "key": return row.key;
    case "tasks": return row.tasks;
    case "successRate": return row.successRate;
    case "median": return row.attemptMs.median;
    case "p90": return row.attemptMs.p90;
    case "failures": return failureTotal(row);
    case "lastUsed": return row.lastUsed;
  }
}

/** Sorted copy. A missing value always sorts last. */
export function sortRows(rows: readonly StatsRow[], sort: Sort): StatsRow[] {
  return [...rows].sort((a, b) => {
    const x = valueOf(a, sort.key);
    const y = valueOf(b, sort.key);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    const order = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y);
    return sort.desc ? -order : order;
  });
}

export function fmtMs(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} m ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} m`;
}

export function fmtRate(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}
