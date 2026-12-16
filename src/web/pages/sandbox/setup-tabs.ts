export const SETUP_TABS = ["install", "items", "dispatcher", "github", "models", "budget", "folders", "egress"] as const;
export type SetupTab = (typeof SETUP_TABS)[number];

export const SETUP_TAB_LABEL: Readonly<Record<SetupTab, string>> = {
  install: "Install",
  items: "Owner items",
  dispatcher: "Dispatcher",
  github: "GitHub",
  models: "Models",
  budget: "Budget",
  folders: "Folders",
  egress: "Egress",
};

export type TabLevel = "ok" | "attention" | "neutral";

export interface TabState {
  readonly level: TabLevel;
  /** Shown in the badge. Null or 0 hides it. */
  readonly count: number | null;
}

export type TabStates = Readonly<Record<SetupTab, TabState>>;

const HASH = /^#\/sandbox\/setup\/([a-z]+)/;
const MEMORY_PREFIX = "orch-setup-tab:";

export function isSetupTab(value: string | null | undefined): value is SetupTab {
  return SETUP_TABS.some((tab) => tab === value);
}

/** The tab named by `#/sandbox/setup/<tab>`, or null for the bare link or an unknown name. */
export function tabFromHash(hash: string): SetupTab | null {
  const name = HASH.exec(hash)?.[1];
  return isSetupTab(name) ? name : null;
}

export function tabHash(tab: SetupTab): string {
  return `#/sandbox/setup/${tab}`;
}

export function readRememberedTab(hostId: string): SetupTab | null {
  try {
    const value = localStorage.getItem(MEMORY_PREFIX + hostId);
    return isSetupTab(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberTab(hostId: string, tab: SetupTab): void {
  try {
    localStorage.setItem(MEMORY_PREFIX + hostId, tab);
  } catch {
    // Storage can be blocked (private mode). The tab still works, only the memory is lost.
  }
}

/** The first tab (in strip order) that needs attention, else Install. */
export function firstAttentionTab(states: TabStates, available: readonly SetupTab[]): SetupTab {
  return available.find((tab) => states[tab].level === "attention") ?? available[0] ?? "install";
}

/** Deep link first, then the last tab of this host, then the first tab that needs attention. */
export function pickTab(hash: string, remembered: SetupTab | null, states: TabStates, available: readonly SetupTab[]): SetupTab {
  const linked = tabFromHash(hash);
  if (linked !== null && available.includes(linked)) return linked;
  if (remembered !== null && available.includes(remembered)) return remembered;
  return firstAttentionTab(states, available);
}
