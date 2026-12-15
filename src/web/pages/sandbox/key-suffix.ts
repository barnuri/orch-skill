import { useSyncExternalStore } from "react";

const KEY = "orch-show-key-suffixes";
const listeners = new Set<() => void>();

/** Setup option "show key suffixes": the last 4 characters of a key in labels. Default on. */
export function readShowKeySuffixes(store: Pick<Storage, "getItem">): boolean {
  try {
    return store.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeShowKeySuffixes(store: Pick<Storage, "setItem">, on: boolean): void {
  try {
    store.setItem(KEY, on ? "on" : "off");
  } catch {
    /* storage blocked: the option lasts until reload */
  }
  listeners.forEach((listener) => listener());
}

/** The suffix itself, or a mask when the option is off. */
export function suffixText(last4: string, show: boolean): string {
  return show ? last4 : "••••";
}

/** A source label such as "Gemini key 1 (…OoxA)" without its suffix when the option is off. */
export function maskKeyLabel(label: string, show: boolean): string {
  return show ? label : label.replace(/\s*\(…[^)]*\)/, "");
}

export function useShowKeySuffixes(): readonly [boolean, (on: boolean) => void] {
  const show = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => readShowKeySuffixes(localStorage),
  );
  return [show, (on) => writeShowKeySuffixes(localStorage, on)] as const;
}
