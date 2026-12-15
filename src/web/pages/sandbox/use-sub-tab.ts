import { useCallback, useSyncExternalStore } from "react";
import { pickSub, subHash } from "./setup-subtabs";
import type { SetupTab } from "./setup-tabs";

function subscribe(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

/** The active sub-tab of a Setup tab (deep link, else the first one) and a setter that updates the hash. */
export function useSubTab(tab: SetupTab): { readonly sub: string; readonly select: (sub: string) => void } {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const select = useCallback((next: string) => { window.location.hash = subHash(tab, next); }, [tab]);
  return { sub: pickSub(hash, tab), select };
}
