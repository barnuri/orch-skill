// Finished-but-alive nodes: the node recorded its result (or wrote its handoff) but its job process still lives and
// its log stopped growing. Typical cause: the agent started a background shell job (`--watch`), and the harness does
// not exit while that job lives. Detection only reads files; `run sync` records it and `node reap` ends it.
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../state/home.ts";
import { jobStatus } from "../state/proc.ts";
import { epochOf } from "../state/clock.ts";
import { settingFrom } from "../state/settings.ts";

/** Minutes without log growth before a finished-but-alive node is reported. */
export const STUCK_AFTER_RESULT_DEFAULT_MIN = 5;

export interface StuckAfterResult {
  node: string;
  job: string;
  idleMin: number;
  /** "result" when `node result` was recorded for this attempt, else "handoff". */
  evidence: "result" | "handoff";
  verdict: string;
}

type Doc = Parameters<typeof settingFrom>[0];

function minutesSetting(doc: Doc, key: string, dflt: number): number {
  const v = settingFrom(doc, key, String(dflt));
  return /^[0-9]+$/.test(v) ? Number(v) : dflt;
}

/** settings.stuck_after_result_min: idle minutes before the report (default 5, 0 = off). */
export const stuckAfterResultMinutes = (doc: Doc): number => minutesSetting(doc, "stuck_after_result_min", STUCK_AFTER_RESULT_DEFAULT_MIN);

/** settings.reap_after_result_min: idle minutes before `run sync` reaps the node by itself (default 10, 0 = off, report only). */
/** Default idle minutes before auto-reap (was off: a finished node idled until a person reaped it, p50 23 min, p90 139 min). */
export const REAP_AFTER_RESULT_DEFAULT_MIN = 10;
export const reapAfterResultMinutes = (doc: Doc): number => minutesSetting(doc, "reap_after_result_min", REAP_AFTER_RESULT_DEFAULT_MIN);

/** settings.result_grace_sec: seconds a job may live after `node result` before `run sync` kills its process group (default 30, 0 = off). */
export const RESULT_GRACE_DEFAULT_SEC = 30;
export const resultGraceSeconds = (doc: Doc): number => minutesSetting(doc, "result_grace_sec", RESULT_GRACE_DEFAULT_SEC);

/** Seconds since this attempt recorded its result, or null when it has none. */
export function resultAgeSec(n: Record<string, any>, nowMs: number): number | null {
  if (typeof n.result?.verdict !== "string" || n.result.verdict === "unknown") return null;
  const at = epochOf(String(n.result.at ?? ""));
  if (at === null || at * 1000 < (attemptStartMs(n) ?? 0) - 1000) return null;
  return Math.floor((nowMs - at * 1000) / 1000);
}

function attemptStartMs(n: Record<string, any>): number | null {
  const t = epochOf(String(n.dispatched_at ?? n.started_at ?? n.started ?? ""));
  return t === null ? null : t * 1000;
}

function ownHandoffMs(home: string, runId: string, n: Record<string, any>): number | null {
  const dir = typeof n.out_dir === "string" && n.out_dir !== "" ? n.out_dir : paths.runOutDir(home, runId, String(n.id));
  const file = join(dir, "handoff.md");
  try {
    const st = statSync(file);
    const text = readFileSync(file, "utf8");
    if (text.trim() === "" || text.startsWith("# Generated handoff")) return null;
    return st.mtimeMs;
  } catch {
    return null;
  }
}

function logMtimeMs(jobDir: string): number | null {
  for (const f of ["log.plain", "log"]) {
    try {
      return statSync(join(jobDir, f)).mtimeMs;
    } catch {
      /* next */
    }
  }
  return null;
}

/** The finished-but-alive evidence of one node, or null. `minutes` 0 turns detection off. */
export function stuckAfterResultOf(home: string, runId: string, n: Record<string, any>, nowMs: number, minutes: number, graceSec = 0): StuckAfterResult | null {
  if (minutes <= 0 || n.status !== "running" || !n.job_id) return null;
  const age = resultAgeSec(n, nowMs);
  if (age !== null && age < graceSec) return null; // grace: the job is still exiting
  const job = String(n.job_id);
  const start = attemptStartMs(n) ?? 0;
  const resultAt = typeof n.result?.verdict === "string" && n.result.verdict !== "unknown" ? epochOf(String(n.result.at ?? "")) : null;
  const hasResult = resultAt !== null && resultAt * 1000 >= start - 1000;
  const handoffMs = hasResult ? null : ownHandoffMs(home, runId, n);
  if (!hasResult && (handoffMs === null || handoffMs < start)) return null;
  const jobDir = join(paths.jobs(home), job);
  if (jobStatus(paths.jobs(home), job) !== "running") return null;
  const logMs = logMtimeMs(jobDir);
  const finishedMs = hasResult ? resultAt! * 1000 : handoffMs!;
  // The log is the activity signal ("has not grown for N minutes"); the finish time only stands in when there is no log.
  const lastMs = logMs ?? finishedMs;
  const idleMin = Math.floor((nowMs - lastMs) / 60_000);
  if (idleMin < minutes) return null;
  return { node: String(n.id), job, idleMin, evidence: hasResult ? "result" : "handoff", verdict: hasResult ? String(n.result.verdict) : "" };
}

/** Every finished-but-alive node of a run. */
export function findStuckAfterResult(home: string, runId: string, run: { nodes: Array<Record<string, any>> }, nowMs: number, minutes: number, graceSec = 0): StuckAfterResult[] {
  return run.nodes.map((n) => stuckAfterResultOf(home, runId, n, nowMs, minutes, graceSec)).filter((x): x is StuckAfterResult => x !== null);
}

export const reapCommand = (runId: string, node: string): string => `dispatch.ts node reap ${runId} ${node}`;

/** One process line: pid, parent pid, CPU percent and state letters. */
export interface ProcRow { pid: number; ppid: number; cpu: number; stat: string }

function psRows(): ProcRow[] {
  if (process.platform === "win32") return [];
  const r = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,%cpu=,stat="], { stdout: "pipe", stderr: "ignore" });
  if (r.exitCode !== 0) return [];
  return r.stdout.toString().split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), stat: m[4]! }] : [];
  });
}

function newestMtime(dir: string): number {
  let best = 0;
  try {
    // The node's own reports are not activity: only another file (a build or rollout log) counts.
    for (const name of readdirSync(dir).filter((f) => !/^(handoff|evidence|result|goal)[.\w-]*$/i.test(f))) {
      try {
        // Like state/timing.ts: a symlink counts only when it points at a file; a linked directory's own timestamp is not local work.
        const full = join(dir, name);
        const st = lstatSync(full).isSymbolicLink() ? statSync(full) : lstatSync(full);
        if (lstatSync(full).isSymbolicLink() && !st.isFile()) continue;
        best = Math.max(best, st.mtimeMs);
      } catch { /* gone */ }
    }
  } catch { /* no dir */ }
  return best;
}

/**
 * A finished-but-alive job that still does real work: a descendant of the job process below the harness is busy (CPU >= 5% or running),
 * or a file in the node's out dir grew in the last 5 minutes (a build or rollout writing its own log). The report is
 * suppressed while this holds.
 */
export function jobChildBusy(home: string, runId: string, n: Record<string, any>, nowMs: number, rows: ProcRow[] = psRows()): boolean {
  if (nowMs - newestMtime(paths.runOutDir(home, runId, String(n.id))) < 5 * 60_000) return true;
  let pid = 0;
  try { pid = Number(readFileSync(join(paths.jobs(home), String(n.job_id ?? ""), "pid"), "utf8").trim()) || 0; } catch { /* no pid */ }
  if (!pid) return false;
  const kids = new Map<number, ProcRow[]>();
  for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r]);
  // Depth 1 is the harness itself; a background command (build, rollout) runs below it.
  const queue: Array<[number, number]> = [[pid, 0]];
  const seen = new Set<number>([pid]);
  while (queue.length) {
    const [cur, depth] = queue.shift()!;
    for (const k of kids.get(cur) ?? []) {
      if (seen.has(k.pid)) continue;
      seen.add(k.pid);
      if (depth + 1 >= 2 && (k.cpu >= 5 || k.stat.startsWith("R"))) return true;
      queue.push([k.pid, depth + 1]);
    }
  }
  return false;
}
