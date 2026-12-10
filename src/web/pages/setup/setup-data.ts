import type { StepRailItem } from "../../components/StepRail";

export type SetupScreen = "overview" | "cluster" | "models" | "harnesses" | "accounts" | "github" | "repos" | "review";
export type SetupCheckState = "done" | "attention" | "blocked" | "pending";

export interface SetupItem {
  readonly id: Exclude<SetupScreen, "overview">;
  readonly label: string;
  readonly state: SetupCheckState;
  readonly detail: string;
  readonly href: string;
}

export const SETUP_ITEMS: readonly SetupItem[] = [
  { id: "cluster", label: "Cluster", state: "done", detail: "minikube ready · gVisor enabled", href: "#/setup/cluster" },
  { id: "models", label: "Models", state: "done", detail: "4 providers · quotas healthy", href: "#/setup/models" },
  { id: "harnesses", label: "Harnesses", state: "attention", detail: "7 installed · 2 logins needed", href: "#/setup/harnesses" },
  { id: "accounts", label: "Accounts", state: "done", detail: "3 bot accounts verified", href: "#/setup/accounts" },
  { id: "github", label: "GitHub App", state: "done", detail: "orch-agent · 4 repositories", href: "#/setup/github" },
  { id: "repos", label: "Repos", state: "attention", detail: "2 selections need a ruleset", href: "#/setup/repos" },
  { id: "review", label: "Review", state: "pending", detail: "One dry run before launch", href: "#/setup/review" },
] as const;

export function setupSteps(current: SetupScreen): StepRailItem[] {
  return SETUP_ITEMS.map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail,
    status: current === item.id ? "current" : item.state,
    onSelect: () => { location.hash = item.href.slice(1); },
  }));
}

export function nextSetupItem(items: readonly SetupItem[] = SETUP_ITEMS): SetupItem {
  const next = items.find((item) => item.state !== "done");
  if (next === undefined) {
    throw new Error("setup items are empty");
  }
  return next;
}
