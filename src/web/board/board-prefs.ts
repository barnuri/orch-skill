import { BOARD_COLUMNS, type BoardColumn } from "../../shared/board/board-column";
export const HIDE_DONE_KEY = "orch.board.hideDone";
export const SOURCE_KEY = "orch.board.source";
export type { SourceFilter } from "../../shared/board/board-filters";
import { DEFAULT_DONE_AGE, DONE_AGES, type DoneAge, type LinkFilter, type SourceFilter } from "../../shared/board/board-filters";

function get(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}
function set(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // storage blocked: the choice lasts for this page only
  }
}

/** The Sandbox > Board page keeps its own saved filters, apart from the top-level Board. */
export const SANDBOX_HIDE_DONE_KEY = "orch.sandboxBoard.hideDone";

export const loadHideDone = (key: string = HIDE_DONE_KEY): boolean => get(key) === "1";
export const saveHideDone = (v: boolean, key: string = HIDE_DONE_KEY): void => set(key, v ? "1" : "0");
export function loadSource(): SourceFilter {
  const v = get(SOURCE_KEY);
  return v === "run" || v === "sandbox" || v === "run-card" ? v : "all";
}
export const saveSource = (v: SourceFilter): void => set(SOURCE_KEY, v);

/** "Hide done" (key unchanged) hides both finished columns: done and cancelled. */
export const visibleColumns = (hideDone: boolean): BoardColumn[] => BOARD_COLUMNS.filter((c) => !(hideDone && (c === "done" || c === "cancelled")));

export const LINK_KEY = "orch.board.linkFilters.v1";
export const SANDBOX_LINK_KEY = "orch.sandboxBoard.linkFilters.v1";
const LINKS: readonly string[] = ["all", "has", "none"];
export interface LinkFilters { pr: LinkFilter; issue: LinkFilter }

/** Versioned JSON `{v:1,pr,issue}`. Anything else (corrupt, other version, bad option) gives the defaults. */
export function loadLinkFilters(key: string = LINK_KEY): LinkFilters {
  const raw = get(key);
  if (raw === null) return { pr: "all", issue: "all" };
  try {
    const o = JSON.parse(raw) as { v?: unknown; pr?: unknown; issue?: unknown } | null;
    if (o !== null && typeof o === "object" && o.v === 1 && typeof o.pr === "string" && typeof o.issue === "string" && LINKS.includes(o.pr) && LINKS.includes(o.issue)) return { pr: o.pr as LinkFilter, issue: o.issue as LinkFilter };
  } catch {
    // corrupt value: defaults
  }
  return { pr: "all", issue: "all" };
}
export const saveLinkFilters = (f: LinkFilters, key: string = LINK_KEY): void => set(key, JSON.stringify({ v: 1, ...f }));

export const DONE_AGE_KEY = "orch.board.doneAge.v1";
export const SANDBOX_DONE_AGE_KEY = "orch.sandboxBoard.doneAge.v1";
/** Unknown or missing value gives the default (7 days). */
export function loadDoneAge(key: string = DONE_AGE_KEY): DoneAge {
  const v = get(key);
  return DONE_AGES.find((a) => a === v) ?? DEFAULT_DONE_AGE;
}
export const saveDoneAge = (v: DoneAge, key: string = DONE_AGE_KEY): void => set(key, v);
