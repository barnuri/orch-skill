import { useCallback, useEffect, useSyncExternalStore } from "react";
import { selectedHostSnapshot } from "../../api/hosts";
import { pickTab, readRememberedTab, rememberTab, tabHash, tabFromHash, type SetupTab, type TabStates } from "./setup-tabs";

function subscribe(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

/** The active Setup tab (deep link, then this host's last tab, then the first one that needs attention) and a setter that updates the hash. */
export function useSetupTab(states: TabStates, available: readonly SetupTab[], settled: boolean): { readonly tab: SetupTab; readonly select: (tab: SetupTab) => void } {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const hostId = selectedHostSnapshot().id;
  const linked = tabFromHash(hash);
  // The attention rule needs the loaded statuses: until then show the first tab, not a jump later.
  const tab = pickTab(hash, readRememberedTab(hostId), settled ? states : EMPTY, available);
  useEffect(() => {
    if (linked !== null) rememberTab(hostId, linked);
  }, [linked, hostId]);
  const select = useCallback((next: SetupTab) => {
    rememberTab(hostId, next);
    window.location.hash = tabHash(next);
  }, [hostId]);
  return { tab, select };
}

const EMPTY: TabStates = {
  items: { level: "neutral", count: null }, install: { level: "neutral", count: null }, dispatcher: { level: "neutral", count: null }, github: { level: "neutral", count: null },
  models: { level: "neutral", count: null }, budget: { level: "neutral", count: null }, folders: { level: "neutral", count: null }, egress: { level: "neutral", count: null },
};
