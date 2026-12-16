import { useSyncExternalStore } from "react";

export const SHOW_TEST_KEY = "sandbox.showTestRepos";
const EVENT = "sandbox-show-test-change";

/** `?test=1` (page query or hash query) turns test repos on and is saved; `?test=0` turns them off. */
export function readShowTest(storage: Pick<Storage, "getItem" | "setItem">, search: string, hash: string): boolean {
  const queries = [search, hash.includes("?") ? hash.slice(hash.indexOf("?")) : ""];
  for (const query of queries) {
    const value = new URLSearchParams(query).get("test");
    if (value === "1" || value === "0") {
      storage.setItem(SHOW_TEST_KEY, value);
      return value === "1";
    }
  }
  return storage.getItem(SHOW_TEST_KEY) === "1";
}

export function setShowTest(on: boolean): void {
  window.localStorage.setItem(SHOW_TEST_KEY, on ? "1" : "0");
  window.dispatchEvent(new Event(EVENT));
}

const subscribe = (onChange: () => void): (() => void) => {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("hashchange", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("hashchange", onChange);
  };
};

export function useShowTest(): boolean {
  return useSyncExternalStore(subscribe, () => readShowTest(window.localStorage, window.location.search, window.location.hash), () => false);
}

/** True for a task or result of a test repo. Dispatchers older than isTest send `test_repo`. */
export const isTestItem = (item: { readonly isTest?: boolean | undefined; readonly test_repo?: boolean | undefined }): boolean => item.isTest ?? item.test_repo ?? false;
