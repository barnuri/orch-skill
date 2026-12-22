import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RECONCILER_FRESH_MS, ReconcilerReportFileSchema, type ReconcilerStatus } from "../../../shared/dto/sandbox-update";

/**
 * Reads `<home>/sandbox-update/reconciler-report.json` (sandbox PR 351, schemaVersion 1) into the dashboard status.
 * Read only. A missing file is `absent`; an unparsable or unknown-version file is `error` (never trusted).
 */
export function readReconcilerStatus(home: string, now: Date): ReconcilerStatus {
  let text: string;
  try { text = readFileSync(join(home, "sandbox-update", "reconciler-report.json"), "utf8"); } catch { return { state: "absent", error: null, ageMs: null, report: null, drift: [] }; }
  let json: unknown;
  try { json = JSON.parse(text); } catch { return { state: "error", error: "reconciler-report.json is not valid JSON", ageMs: null, report: null, drift: [] }; }
  const parsed = ReconcilerReportFileSchema.safeParse(json);
  if (!parsed.success) return { state: "error", error: `reconciler-report.json does not match schemaVersion 1: ${parsed.error.issues[0]?.message ?? "invalid"}`, ageMs: null, report: null, drift: [] };
  const ageMs = Math.max(0, now.getTime() - Date.parse(parsed.data.at));
  const stale = ageMs > RECONCILER_FRESH_MS;
  const r = parsed.data;
  const drift = Object.entries(r.desired)
    .filter(([name, desired]) => r.deployed[name] !== desired)
    .map(([name, desired]) => ({ name, actual: r.deployed[name] ?? null, desired }));
  for (const name of Object.keys(r.deployed)) {
    if (!(name in r.desired)) drift.push({ name, actual: r.deployed[name] ?? null, desired: "absent" });
  }
  const state = stale ? "stale" : r.result === "failed" || r.result === "rolled-back" || r.result === "rollback-skipped" ? "error" : r.result === "dry-run" ? "dry-run" : drift.length > 0 || r.drift.length > 0 ? "drift" : "fresh";
  const error = r.result === "failed" || r.result === "rolled-back" || r.result === "rollback-skipped" ? (r.lastFailure?.reason ?? r.result) : null;
  return { state, error, ageMs, report: r, drift };
}

/** True when a live reconciler (enabled, fresh, not a dry run) is acting on this home: the auto updater must not compete. */
export function reconcilerActive(s: ReconcilerStatus): boolean {
  return s.report !== null && s.report.enabled && s.state !== "stale" && s.state !== "dry-run" && s.state !== "absent";
}
