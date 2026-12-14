import type { BudgetView } from "../../../shared/dto/sandbox";

export type BudgetSource = BudgetView["sources"][number];
export type BudgetWindow = BudgetSource["windows"][number];

/** Status palette key for a source state. The state word stays visible text. */
export const SOURCE_PALETTE: Readonly<Record<BudgetSource["state"], string>> = {
  ready: "done",
  cooling: "waiting",
  quarantined: "error",
  "needs-key": "skipped",
  "needs-login": "skipped",
};

/** "in 2h 5m" for a future instant, "now" when it has passed. */
export function resetsIn(at: number | null, now: number): string {
  if (at === null) return "unknown";
  const seconds = Math.max(0, Math.round((at - now) / 1000));
  if (seconds === 0) return "now";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${m}m`;
  if (m > 0) return `in ${m}m`;
  return `in ${seconds}s`;
}

/** Fraction used of a window, 0..1, or null when the limit is unknown. */
export function usedFraction(window: BudgetWindow): number | null {
  if (window.limit === null || window.limit <= 0) return null;
  return Math.min(1, window.used / window.limit);
}

export function stateText(source: BudgetSource, now: number): string {
  if (source.state === "cooling") return `cooling ${resetsIn(source.until, now)}`;
  if (source.state === "quarantined") return `quarantined ${resetsIn(source.until, now)}`;
  return source.state.replace("-", " ");
}
