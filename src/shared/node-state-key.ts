import { attemptCount } from "./attempt-count.ts";

interface RecoveryNode {
  state_epoch?: string;
  status?: string;
  job_id?: string | null;
  attempts?: unknown[] | null;
  attempt_count?: number | null;
}

// The serial belongs to the run, not the node id: moving a node out and adding it back
// cannot reuse an old key. Pre-epoch nodes start at 0.0 and leave it on their first write.
export function newNodeEpoch(run: { nodes: unknown[]; node_serial?: number }): string {
  run.node_serial = (run.node_serial ?? 0) + 1;
  return `${run.node_serial}.0`;
}

// A successful status assignment consumes exactly one revision, including error -> error.
// This lets a queued running -> error -> retry chain name only its own successor.
export function nextNodeEpoch(node: RecoveryNode): string {
  const [serial, revision] = (node.state_epoch ?? "0.0").split(".");
  return `${serial}.${Number(revision) + 1}`;
}

export function nodeStateKey(node: RecoveryNode): string {
  return `${node.state_epoch ?? "0.0"}:${node.status}:${attemptCount(node)}:${node.job_id ?? ""}`;
}
