import type { NodeStatus } from "./types/node-status";

export const HIDE_DONE_STATUSES = ["done", "skipped", "covered"] as const;
const HIDE_DONE_STATUS_SET: ReadonlySet<string> = new Set(HIDE_DONE_STATUSES);

export interface NodeProgressInput {
  readonly status?: unknown;
}

export interface NodeProgress {
  readonly handled: number;
  readonly needToHandle: number;
  readonly total: number;
}

export function hiddenByHideDone(status: string): boolean {
  return HIDE_DONE_STATUS_SET.has(status);
}

export function nodeProgress(nodes: readonly NodeProgressInput[]): NodeProgress {
  const total = nodes.length;
  const handled = nodes.filter(({ status }) => hiddenByHideDone(String(status ?? ""))).length;
  return { handled, needToHandle: total - handled, total };
}

export function nodeProgressFromCounts(counts: Readonly<Record<NodeStatus, number>>): NodeProgress {
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const handled = HIDE_DONE_STATUSES.reduce((sum, status) => sum + counts[status], 0);
  return { handled, needToHandle: total - handled, total };
}
