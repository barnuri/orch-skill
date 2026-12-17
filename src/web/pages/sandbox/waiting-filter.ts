import { SHOW_TEST_KEY } from "./show-test-repos";

export const WAITING_FILTER_KEY = "sandbox.waitingFilter.v1";

export interface WaitingFilter {
  /** Kinds the owner turned off. A kind not listed here (new or unknown) is shown. */
  readonly hidden: readonly string[];
  readonly showTest: boolean;
}

export const DEFAULT_FILTER: WaitingFilter = { hidden: [], showTest: false };

type Store = Pick<Storage, "getItem" | "setItem">;

/** Reads the saved filter. Anything missing, corrupt or of another version gives the defaults. */
export function loadFilter(storage: Store): WaitingFilter {
  try {
    const raw = storage.getItem(WAITING_FILTER_KEY);
    if (raw === null) return DEFAULT_FILTER;
    const v = JSON.parse(raw) as { v?: unknown; hidden?: unknown; showTest?: unknown };
    if (v === null || typeof v !== "object" || v.v !== 1 || !Array.isArray(v.hidden) || typeof v.showTest !== "boolean") return DEFAULT_FILTER;
    return { hidden: v.hidden.filter((k): k is string => typeof k === "string"), showTest: v.showTest };
  } catch {
    return DEFAULT_FILTER;
  }
}

export function saveFilter(storage: Store, filter: WaitingFilter): void {
  try {
    storage.setItem(WAITING_FILTER_KEY, JSON.stringify({ v: 1, hidden: filter.hidden, showTest: filter.showTest }));
    storage.setItem(SHOW_TEST_KEY, filter.showTest ? "1" : "0");
  } catch { /* storage full or blocked: the filter still works for this visit */ }
}

export const toggleKind = (filter: WaitingFilter, kind: string): WaitingFilter =>
  ({ ...filter, hidden: filter.hidden.includes(kind) ? filter.hidden.filter((k) => k !== kind) : [...filter.hidden, kind] });

export const showAllKinds = (filter: WaitingFilter): WaitingFilter => ({ ...filter, hidden: [] });
export const resetFilter = (): WaitingFilter => DEFAULT_FILTER;

export const isShown = (filter: WaitingFilter, kind: string): boolean => !filter.hidden.includes(kind);

/** Rows left after the filter, plus how many it hides. */
export function applyFilter<T extends { readonly kind: string }>(rows: readonly T[], filter: WaitingFilter): { readonly rows: T[]; readonly hidden: number } {
  const shown = rows.filter((r) => isShown(filter, r.kind));
  return { rows: shown, hidden: rows.length - shown.length };
}

/** Every kind to offer as a chip: the known ones, then any other kind in the counts, in a stable order. */
export function kindsOf(known: readonly string[], counts: Readonly<Record<string, number>>): string[] {
  const extra = Object.keys(counts).filter((k) => !known.includes(k)).sort();
  return [...known, ...extra].filter((k) => (counts[k] ?? 0) > 0);
}

export const KIND_ICON: Readonly<Record<string, string>> = {
  pull_request: "⇄", failed: "✕", input: "?", credential: "⚙", policy: "§", quota: "◔",
};
