import type { NodeStatus } from "./types/node-status";

export interface NodeProgressInput {
  readonly status?: unknown;
}

export interface NodeProgress {
  readonly finished: number;
  readonly undone: number;
  readonly total: number;
}

export function nodeProgress(nodes: readonly NodeProgressInput[]): NodeProgress {
  const total = nodes.length;
  const finished = nodes.filter(({ status }) => status === "done" || status === "skipped" || status === "covered").length;
  return { finished, undone: total - finished, total };
}

export function nodeProgressFromCounts(counts: Readonly<Record<NodeStatus, number>>): NodeProgress {
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const finished = counts.done + counts.skipped + counts.covered;
  return { finished, undone: total - finished, total };
}
