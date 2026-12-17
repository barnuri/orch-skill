import { BOARD_COLUMNS, type BoardColumn } from "../../shared/board/board-column";
export const HIDE_DONE_KEY = "orch.board.hideDone";
export const SOURCE_KEY = "orch.board.source";
export type SourceFilter = "all" | "run" | "sandbox";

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
  return v === "run" || v === "sandbox" ? v : "all";
}
export const saveSource = (v: SourceFilter): void => set(SOURCE_KEY, v);

/** "Hide done" (key unchanged) hides both finished columns: done and cancelled. */
export const visibleColumns = (hideDone: boolean): BoardColumn[] => BOARD_COLUMNS.filter((c) => !(hideDone && (c === "done" || c === "cancelled")));
