import type { RouteSanityRow } from "../../api/route-sanity";
import { comboId } from "../../../shared/route-sanity";

export function rowId(row: RouteSanityRow): string {
  return row.state.id !== "" ? row.state.id : comboId(row.candidate);
}

export function selectable(row: RouteSanityRow): boolean {
  return row.candidate.free && row.candidate.unavailableReason === null;
}

/** Toggles one id. Returns a new set. */
export function toggle(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Checkbox multi-select over the shown rows: selects every selectable shown row, or clears them. */
export function toggleAll(selected: ReadonlySet<string>, rows: readonly RouteSanityRow[]): Set<string> {
  const ids = rows.filter(selectable).map(rowId);
  const all = ids.length > 0 && ids.every((i) => selected.has(i));
  const next = new Set(selected);
  for (const i of ids) {
    if (all) next.delete(i);
    else next.add(i);
  }
  return next;
}

/** Only ids still present and selectable. An empty result means nothing may run. */
export function runnableIds(selected: ReadonlySet<string>, rows: readonly RouteSanityRow[]): string[] {
  const ok = new Set(rows.filter(selectable).map(rowId));
  return [...selected].filter((i) => ok.has(i));
}

export function verifiedLabel(row: RouteSanityRow): string {
  return row.state.lastVerifiedSuccess === null ? "Never" : new Date(row.state.lastVerifiedSuccess).toLocaleString();
}

const RESULT_LABEL = { success: "Succeeded", failed: "Failed", cancelled: "Cancelled", unproven: "Unproven", fallback: "Fallback used" } as const;

/** The latest result, separate from the last verified success. */
export function latestLabel(row: RouteSanityRow): string {
  const a = row.state.latestAttempt;
  return a === null ? "No attempt yet" : `${RESULT_LABEL[a.result]} · ${new Date(a.at).toLocaleString()}`;
}

/** Shown text is capped and stripped of key-like tokens again on the client. */
export function safeText(text: string): string {
  return text.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").replace(/\b(sk|gsk|key|ghp)[-_][A-Za-z0-9_-]{8,}/gi, "[redacted]").slice(0, 300);
}
