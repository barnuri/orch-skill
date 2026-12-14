import type { FreeKeyRow } from "../../../shared/dto/sandbox-free-keys";
import { FREE_KEY_GUIDES } from "./free-keys-catalog";

export const FREE_KEY_FILTERS = ["all", "working", "no_key", "needs_card", "no_train", "may_train"] as const;
export type FreeKeyFilter = (typeof FREE_KEY_FILTERS)[number];

export const FILTER_LABEL: Readonly<Record<FreeKeyFilter, string>> = {
  all: "All",
  working: "Working",
  no_key: "No key",
  needs_card: "Needs card",
  no_train: "No-train",
  may_train: "May-train",
};

/** True for a provider that serves now: it has a key (or needs none) and the hub reports it ready. */
export function isWorking(row: FreeKeyRow): boolean {
  return row.state === "ready";
}

/** A provider needs a card unless its own page says no. "check on the site" counts as needs-card so the owner looks. */
export function needsCard(row: FreeKeyRow): boolean {
  return FREE_KEY_GUIDES[row.provider].card !== "no";
}

export function matchesFilter(row: FreeKeyRow, filter: FreeKeyFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "working":
      return isWorking(row);
    case "no_key":
      return row.needsKey && row.keys.length === 0;
    case "needs_card":
      return needsCard(row);
    case "no_train":
      return row.dataPolicy === "no-train";
    case "may_train":
      return row.dataPolicy === "may-train";
  }
}

export function matchesQuery(row: FreeKeyRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle === "" || row.name.toLowerCase().includes(needle) || row.provider.includes(needle);
}

export function countFor(rows: readonly FreeKeyRow[], filter: FreeKeyFilter): number {
  return rows.filter((row) => matchesFilter(row, filter)).length;
}
