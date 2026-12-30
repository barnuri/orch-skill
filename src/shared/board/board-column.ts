import { NODE_STATUSES, type NodeStatus } from "../types/node-status";

export const BOARD_COLUMNS = ["open", "in-progress", "stalled", "needs-me", "failed", "cancelled", "done"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

export const BOARD_COLUMN_LABELS: Readonly<Record<BoardColumn, string>> = {
  open: "Open",
  "in-progress": "In progress",
  stalled: "Stalled / depends on other task",
  "needs-me": "Needs me / waiting for review",
  failed: "Failed",
  cancelled: "Closed / cancelled",
  done: "Done / merged",
};

export type BoardPrState = "open" | "merged" | "closed" | "unknown";

export interface BoardNodeInput {
  status: NodeStatus | string;
  stalled?: boolean | null;
  stuck_after_result?: unknown;
  needs_user?: string | null;
  hold?: string | null;
  unverified?: boolean | null;
  reviewed?: boolean | null;
  reviewed_at?: string | null;
  next_retry_at?: string | null;
}

export interface BoardColumnInput {
  node: BoardNodeInput;
  runPaused: boolean;
  waitingOn: readonly string[];
  pr: { state: BoardPrState } | null;
  requirementStatus: string | null;
}

/** The one place that picks a column for a run node. First matching rule wins. */
export function boardColumn(input: BoardColumnInput): BoardColumn {
  const { node, pr } = input;
  const prState = pr?.state ?? null;
  if (prState === "merged") return "done";
  if (node.status === "stopped" || node.status === "skipped" || node.status === "covered" || prState === "closed") return "cancelled";
  if (input.requirementStatus === "superseded" || input.requirementStatus === "waived") return "cancelled";
  if (node.status === "blocked-user" || (typeof node.needs_user === "string" && node.needs_user !== "")) return "needs-me";
  if (node.status === "error") return "failed";
  if (node.status === "done") {
    return (node.unverified === true || prState === "open") && !(node.reviewed === true && node.reviewed_at != null) ? "needs-me" : "done";
  }
  if (node.status === "running") {
    return node.stalled === true || (node.stuck_after_result !== undefined && node.stuck_after_result !== null && node.stuck_after_result !== false) || input.runPaused ? "stalled" : "in-progress";
  }
  if (node.status === "waiting") {
    const held = typeof node.hold === "string" && node.hold !== "";
    const retry = typeof node.next_retry_at === "string" && node.next_retry_at !== "";
    return held || retry || input.waitingOn.length > 0 ? "stalled" : "open";
  }
  return "open";
}

export function isKnownNodeStatus(status: string): boolean {
  return (NODE_STATUSES as readonly string[]).includes(status);
}

const MODEL_POLICY_REFUSAL = /^Refused: the task pins sandbox-model: [^,\s]+, a may-train source, but this repository is no-train(?:[.!;:]| \(|$)/i;

export function sandboxFailureColumn(reason?: string | null): "needs-me" | "failed" {
  return MODEL_POLICY_REFUSAL.test(reason?.trim() ?? "") ? "needs-me" : "failed";
}

export interface SandboxTaskInput {
  state: string;
  pr_url?: string | null;
  merged?: boolean | null;
  reason?: string | null;
}

/** Sandbox task state to board column. Closed tasks share the cancelled column. */
export function sandboxTaskColumn(task: SandboxTaskInput): BoardColumn {
  switch (task.state) {
    case "queued": return "open";
    case "running": return "in-progress";
    case "waiting-quota": return "stalled";
    case "failed": return sandboxFailureColumn(task.reason);
    case "pr-open": return task.merged === true ? "done" : "needs-me";
    case "merged":
    case "done": return "done";
    case "dismissed":
    case "rejected":
    case "refused":
    case "cancelled": return "cancelled";
    default: return "open";
  }
}

export interface RunColumnInput {
  status: string;
  paused?: boolean | null;
  stopped?: boolean | null;
  /** Nodes that wait for a person (blocked-user, needs_user) or have a pending ask. */
  waitingOnUser: number;
  stale: number;
}

/** Run to board column: running -> In progress, asks -> Needs me, paused/stale -> Stalled, error -> Failed, stopped -> Cancelled, finished -> Done. */
export function runColumn(run: RunColumnInput): BoardColumn {
  if (run.status === "done") return "done";
  if (run.status === "error") return "failed";
  if (run.status === "cancelled" || run.status === "covered" || run.stopped === true) return "cancelled";
  if (run.status !== "running") return "open";
  if (run.waitingOnUser > 0) return "needs-me";
  if (run.paused === true || run.stale > 0) return "stalled";
  return "in-progress";
}
