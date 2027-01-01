import { useSyncExternalStore } from "react";

export const SHOW_NOT_WANTED_KEY = "sandbox.showNotWanted";
const EVENT = "sandbox-show-not-wanted-change";

export function setShowNotWanted(on: boolean): void {
  window.localStorage.setItem(SHOW_NOT_WANTED_KEY, on ? "1" : "0");
  window.dispatchEvent(new Event(EVENT));
}

const read = (): boolean => typeof window !== "undefined" && window.localStorage.getItem(SHOW_NOT_WANTED_KEY) === "1";
const subscribe = (onChange: () => void): (() => void) => {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
};

/** The "Show not wanted" switch, saved in localStorage. */
export function useShowNotWanted(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

/** Waiting-row ids a Setup item may appear under (`credential:login:<id>`, `credential:key:<id>`). */
export function credentialIdsOf(itemId: string): string[] {
  const alias = itemId === "copilot" ? "copilot-cli" : itemId;
  return [`credential:login:${alias}`, `credential:key:${alias}`, `credential:key:${alias}:1`];
}

/** Rows the dispatcher lets the owner mark not wanted. Quota and policy rows are not. */
export const isDismissible = (id: string): boolean => /^(pr|failed|plan|chat|credential):./.test(id);
