import { useSyncExternalStore } from "react";
import { selectedHostSnapshot, subscribeSelectedHost } from "./hosts";
import type { SelectedHost } from "./hosts";

export function useSelectedHost(): SelectedHost {
  return useSyncExternalStore(subscribeSelectedHost, selectedHostSnapshot, selectedHostSnapshot);
}
