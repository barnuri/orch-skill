// Run findings: <run>/findings.jsonl, one JSON object per line. Written by the retro intake and the watchdog, read
// by `run retro` and the run-end self-review. Append only; a finding is never edited or deleted.
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../state/home.ts";

export const LABELS = ["caught", "missed", "false_positive"] as const;
export type DetectionLabel = (typeof LABELS)[number];

// `label` is set by a reviewer (run finding --label) or by the complaint intake; absent means unlabelled.
export interface Finding { at: string; code: string; text: string; evidence: string[]; label?: DetectionLabel }

export function findingsFile(home: string, runId: string): string {
  return join(paths.runs(home), runId, "findings.jsonl");
}

export function appendFinding(home: string, runId: string, f: Finding): void {
  const dir = join(paths.runs(home), runId);
  mkdirSync(dir, { recursive: true });
  appendFileSync(findingsFile(home, runId), JSON.stringify(f) + "\n");
}

export function readFindings(home: string, runId: string): Finding[] {
  const file = findingsFile(home, runId);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "").flatMap((l) => {
    try { return [JSON.parse(l) as Finding]; } catch { return []; }
  });
}
