// Detection summary for retro.md: read only from <run>/findings.jsonl (the findings store). Pure: the caller passes
// the stored findings, the run's finish time and the lesson codes already saved for the repo.
import type { Finding as StoredFinding } from "./findings.ts";

export type DetectionLabel = "caught" | "missed" | "false_positive";
export interface DetectionSection {
  total: number;
  by_code: { code: string; count: number }[];
  labels: Record<DetectionLabel | "unlabelled", number>;
  latency_secs: number | null;
  repeated: { code: string; count: number; lesson: boolean }[];
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

// A finding may carry `label` ("caught" | "missed" | "false_positive") when a person or the coordinator reviewed it.
export function detectionSection(findings: StoredFinding[], finishedIso: string | null, lessonCodes: string[]): DetectionSection {
  const counts = new Map<string, number>();
  const labels: DetectionSection["labels"] = { caught: 0, missed: 0, false_positive: 0, unlabelled: 0 };
  for (const f of findings) {
    counts.set(f.code, (counts.get(f.code) ?? 0) + 1);
    const l = (f as StoredFinding & { label?: DetectionLabel }).label;
    labels[l && l in labels ? l : "unlabelled"]++;
  }
  const first = findings.map((f) => ms(f.at)).filter((t): t is number => t !== null).sort((a, b) => a - b)[0];
  const end = ms(finishedIso);
  const latency = first !== undefined && end !== null ? Math.max(0, Math.round((end - first) / 1000)) : null;
  const by_code = [...counts].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  const repeated = by_code.filter((x) => x.count >= 2).map((x) => ({ ...x, lesson: lessonCodes.includes(x.code) }));
  return { total: findings.length, by_code, labels, latency_secs: latency, repeated };
}

export function renderDetectionMd(d: DetectionSection): string[] {
  const L = ["## Detection", ""];
  L.push(`- Stored findings: ${d.total}${d.by_code.length ? ` (${d.by_code.map((x) => `${x.code} x${x.count}`).join(", ")})` : ""}`);
  L.push(`- Caught ${d.labels.caught}, missed ${d.labels.missed}, false positive ${d.labels.false_positive}, unlabelled ${d.labels.unlabelled}`);
  L.push(`- Latency, first finding to run finish: ${d.latency_secs === null ? "n/a" : `${d.latency_secs} s`}`);
  if (d.repeated.length === 0) L.push("- Repeated finding classes: none");
  for (const r of d.repeated) L.push(`- Repeated ${r.code} x${r.count}: ${r.lesson ? "lesson saved" : "lesson due, no lesson saved"}`);
  return [...L, ""];
}
