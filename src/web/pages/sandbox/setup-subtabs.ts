import type { SetupTab } from "./setup-tabs";

/** Second-level tabs inside a Setup tab. Only the tabs listed here have them. The first entry is the default. */
export const SUB_TABS = {
  github: ["token", "repositories", "auto-merge"],
  models: ["policy", "keys", "ranking", "logins"],
} as const;

export type SubTabParent = keyof typeof SUB_TABS;

export const SUB_TAB_LABEL: Readonly<Record<string, string>> = {
  token: "Token",
  repositories: "Repositories",
  "auto-merge": "Auto-merge",
  policy: "Policy",
  keys: "Keys",
  ranking: "Ranking data",
  logins: "Harness logins",
};

const HASH = /^#\/sandbox\/setup\/([a-z]+)\/([a-z-]+)/;

export function subTabsOf(tab: SetupTab): readonly string[] {
  return tab === "github" || tab === "models" ? SUB_TABS[tab] : [];
}

/** The sub-tab named by `#/sandbox/setup/<tab>/<sub>` when it belongs to `tab`, else null. */
export function subFromHash(hash: string, tab: SetupTab): string | null {
  const match = HASH.exec(hash);
  if (match === null || match[1] !== tab) return null;
  const name = match[2] ?? "";
  return subTabsOf(tab).includes(name) ? name : null;
}

/** Deep link first, else the first sub-tab of the tab. Empty string when the tab has none. */
export function pickSub(hash: string, tab: SetupTab): string {
  return subFromHash(hash, tab) ?? subTabsOf(tab)[0] ?? "";
}

export function subHash(tab: SetupTab, sub: string): string {
  return `#/sandbox/setup/${tab}/${sub}`;
}
