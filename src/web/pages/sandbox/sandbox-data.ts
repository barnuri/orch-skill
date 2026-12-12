import type { StepRailItem } from "../../components/StepRail";

export type SandboxScreen = "overview" | "cluster" | "models" | "harnesses" | "accounts" | "github" | "repos" | "review" | "tasks" | "chat";
export type SandboxCheckState = "done" | "attention" | "blocked" | "pending";

export interface SandboxItem {
  readonly id: Exclude<SandboxScreen, "overview">;
  readonly label: string;
  readonly state: SandboxCheckState;
  readonly detail: string;
  readonly href: string;
}

export const SANDBOX_ITEMS: readonly SandboxItem[] = [
  { id: "cluster", label: "Cluster", state: "done", detail: "minikube ready · gVisor enabled", href: "#/sandbox/cluster" },
  { id: "models", label: "Models", state: "done", detail: "4 providers · quotas healthy", href: "#/sandbox/models" },
  { id: "harnesses", label: "Harnesses", state: "attention", detail: "7 installed · 2 logins needed", href: "#/sandbox/harnesses" },
  { id: "accounts", label: "Accounts", state: "done", detail: "3 bot accounts verified", href: "#/sandbox/accounts" },
  { id: "github", label: "GitHub App", state: "done", detail: "orch-agent · 4 repositories", href: "#/sandbox/github" },
  { id: "repos", label: "Repos", state: "attention", detail: "2 selections need a ruleset", href: "#/sandbox/repos" },
  { id: "review", label: "Review", state: "pending", detail: "One dry run before launch", href: "#/sandbox/review" },
] as const;

export function sandboxSteps(current: SandboxScreen): StepRailItem[] {
  return SANDBOX_ITEMS.map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail,
    status: current === item.id ? "current" : item.state,
    onSelect: () => { location.hash = item.href.slice(1); },
  }));
}

export function nextSandboxItem(items: readonly SandboxItem[] = SANDBOX_ITEMS): SandboxItem {
  const next = items.find((item) => item.state !== "done");
  if (next === undefined) {
    throw new Error("sandbox items are empty");
  }
  return next;
}
