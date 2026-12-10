import type { MemoryEntry } from "../../shared/types/memory-entry";

export type DataPolicy = "no-train" | "may-train";
export type PolicyFilter = "all" | DataPolicy;

export interface WeeklyOutcome {
  readonly key: string;
  readonly label: string;
  readonly total: number;
  readonly success: number;
  readonly rate: number;
}

export interface LeaderboardRow {
  readonly key: string;
  readonly taskKind: string;
  readonly harness: string;
  readonly model: string;
  readonly policy: DataPolicy;
  readonly total: number;
  readonly success: number;
  readonly rate: number;
}

interface LearningMemoryEntry extends MemoryEntry {
  readonly data_policy?: string;
  readonly evidence?: Record<string, unknown>;
}

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const RECENT_WEEK_COUNT = 6;

function policyOf(entry: LearningMemoryEntry): DataPolicy {
  const evidencePolicy = entry.evidence?.["data_policy"];
  return entry.data_policy === "no-train" || evidencePolicy === "no-train" ? "no-train" : "may-train";
}

function successOf(entry: MemoryEntry): number {
  return entry.outcome === "success" ? 1 : 0;
}

function safeTime(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function weekStart(value: number): number {
  const date = new Date(value);
  const day = date.getUTCDay();
  const mondayOffset = day === 0 ? 6 : day - 1;
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime() - mondayOffset * DAY_MS;
}

function weekLabel(value: number, includeYear = false): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    ...(includeYear ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  }).format(new Date(value));
}

export function weeklyOutcomes(entries: readonly MemoryEntry[], filter: PolicyFilter, now = new Date()): WeeklyOutcome[] {
  const newest = weekStart(now.getTime());
  const buckets = new Map<number, { total: number; success: number }>();
  for (let index = RECENT_WEEK_COUNT - 1; index >= 0; index -= 1) {
    buckets.set(newest - index * WEEK_MS, { total: 0, success: 0 });
  }
  for (const entry of entries) {
    const timestamp = safeTime(entry.ts);
    if (timestamp === null || (filter !== "all" && policyOf(entry) !== filter)) {
      continue;
    }
    const bucket = buckets.get(weekStart(timestamp));
    if (bucket !== undefined) {
      bucket.total += 1;
      bucket.success += successOf(entry);
    }
  }
  return [...buckets].map(([start, value]) => ({
    key: new Date(start).toISOString().slice(0, 10),
    label: weekLabel(start),
    total: value.total,
    success: value.success,
    rate: value.total === 0 ? 0 : Math.round((value.success / value.total) * 100),
  }));
}

export function leaderboard(entries: readonly MemoryEntry[], filter: PolicyFilter): LeaderboardRow[] {
  const groups = new Map<string, { taskKind: string; harness: string; model: string; policy: DataPolicy; total: number; success: number }>();
  for (const entry of entries) {
    const policy = policyOf(entry);
    if (filter !== "all" && policy !== filter) {
      continue;
    }
    const taskKind = entry.task_kind?.trim() || "unspecified";
    const harness = entry.harness?.trim() || "unknown harness";
    const model = entry.model_id?.trim() || entry.model?.trim() || entry.profile?.trim() || "unknown model";
    const key = `${taskKind}\u0000${harness}\u0000${model}\u0000${policy}`;
    const current = groups.get(key) ?? { taskKind, harness, model, policy, total: 0, success: 0 };
    current.total += 1;
    current.success += successOf(entry);
    groups.set(key, current);
  }
  return [...groups].map(([key, value]) => ({
    key,
    ...value,
    rate: Math.round((value.success / value.total) * 100),
  })).sort((left, right) => right.rate - left.rate || right.total - left.total || left.taskKind.localeCompare(right.taskKind));
}

export function totalRate(entries: readonly MemoryEntry[], filter: PolicyFilter): { total: number; success: number; rate: number } {
  const matched = entries.filter((entry) => filter === "all" || policyOf(entry) === filter);
  const success = matched.reduce((sum, entry) => sum + successOf(entry), 0);
  return { total: matched.length, success, rate: matched.length === 0 ? 0 : Math.round((success / matched.length) * 100) };
}

export function formatWeekRange(week: WeeklyOutcome): string {
  const start = Date.parse(`${week.key}T00:00:00.000Z`);
  return `${weekLabel(start, true)}–${weekLabel(start + 6 * DAY_MS)}`;
}
