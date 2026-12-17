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

export const loadHideDone = (): boolean => get(HIDE_DONE_KEY) === "1";
export const saveHideDone = (v: boolean): void => set(HIDE_DONE_KEY, v ? "1" : "0");
export function loadSource(): SourceFilter {
  const v = get(SOURCE_KEY);
  return v === "run" || v === "sandbox" ? v : "all";
}
export const saveSource = (v: SourceFilter): void => set(SOURCE_KEY, v);
