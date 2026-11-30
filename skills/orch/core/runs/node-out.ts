// The node out folder as an absolute path. opencode shells do not see ORCH_NODE_OUT, so every text that reaches a
// node names the folder itself instead of the variable.
import { join } from "node:path";
import type { RunState } from "../state/store.ts";

export function expandNodeOut(text: string, outDir: string): string {
  return text.replaceAll("${ORCH_NODE_OUT}", outDir).replaceAll("$ORCH_NODE_OUT", outDir);
}

export function nodeOutPath(home: string, runId: string, nodeId: string, run: RunState | null | undefined): string {
  const rec = run?.nodes?.find((n: any) => n.id === nodeId)?.out_dir;
  return rec ? String(rec) : join(home, "runs", runId, "out", nodeId);
}
