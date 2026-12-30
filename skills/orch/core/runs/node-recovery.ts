// Explicit temporary node holds: a durable TTL, reason, owner and next check, with a deterministic status
// and one safe action per kind. A legacy `hold` string (no temp_hold) is a manual hold and is never released.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { blockersOf } from "./projection.ts";
import { startInProgress } from "./start-reservation.ts";
import { orchHome, paths } from "../state/home.ts";
import { acquireLock } from "../state/lock.ts";
import { jobStatus, parseDuration } from "../state/proc.ts";
import { appendEvents, loadRun, saveRun, type RunState } from "../state/store.ts";
import { epochOf, nowIso } from "../state/clock.ts";

export const HOLD_KINDS = ["stale", "timed", "dependency", "manual", "missing_input", "quota"] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];

export interface TempHold {
  kind: HoldKind;
  reason: string;
  owner: string;
  set_at_ms: number;
  expires_at_ms: number;
  next_check_ms: number;
  /** Interval between checks; the next check is rescheduled by this much. */
  check_every_ms?: number;
  /** missing_input: files that must exist before release. */
  inputs?: string[];
  /** Set once, when the TTL first passed and the hold needed a decision. */
  expired_at_ms?: number;
  /** The last decision, kept so a restart and the reports agree on the one safe action. */
  action?: HoldAction;
}

export type HoldAction = "wait" | "release" | "keep-manual" | "needs-quota-check" | "job-live-keep" | "wait-dependency" | "wait-input";
export interface HoldStatus {
  kind: HoldKind | "legacy-manual";
  expired: boolean;
  action: HoldAction;
  detail: string;
}

export interface HoldEnv {
  settled: (id: string) => boolean;
  fileExists: (p: string) => boolean;
  /** `jobStatus` text for the node's job, or null when it has no job. */
  jobState: (n: any) => string | null;
  /** A live job bound to the node, whether or not the run state names it. */
  boundJob?: (n: any) => string | null;
}

const MAX_TTL_MS = 7 * 86_400_000;

const INITIAL_ACTION: Record<HoldKind, HoldAction> = {
  stale: "wait",
  timed: "wait",
  quota: "wait",
  manual: "keep-manual",
  dependency: "wait-dependency",
  missing_input: "wait-input",
};

export function parseHoldArgs(args: string[], nowMs: number): TempHold | string {
  const get = (k: string): string | undefined => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const kind = get("--kind") as HoldKind;
  if (!HOLD_KINDS.includes(kind)) return `--kind must be one of ${HOLD_KINDS.join("|")}`;
  const reason = (get("--reason") ?? "").trim(), owner = (get("--owner") ?? "").trim();
  if (!reason || !owner) return "--reason and --owner are required";
  const ttl = parseDuration(get("--ttl") ?? "");
  if (!ttl || ttl * 1000 > MAX_TTL_MS) return "--ttl must be a duration like 10m, at most 7d";
  const ckRaw = get("--next-check");
  const ck = ckRaw === undefined ? Math.min(ttl, 300) : parseDuration(ckRaw);
  if (!ck) return "--next-check must be a duration like 2m";
  const inputs = (get("--input") ?? "").split(",").filter(Boolean).map((p) => resolve(p));
  if (kind === "missing_input" && inputs.length === 0) return "missing_input needs --input a,b";
  return { kind, reason, owner, set_at_ms: nowMs, expires_at_ms: nowMs + ttl * 1000, next_check_ms: nowMs + Math.min(ck, ttl) * 1000, action: INITIAL_ACTION[kind], check_every_ms: ck * 1000, ...(inputs.length ? { inputs } : {}) };
}

// Resume moves a stopped node to waiting before dispatch. Its closed segment still records the stop.
function previousAttemptEnded(n: Record<string, unknown>): boolean {
  if (n.seg_open || !["waiting", "done", "error", "skipped", "stopped", "covered"].includes(String(n.status))) {
    return false;
  }
  if (n.status === "error" && typeof n.error === "string" && n.error.trim() !== "") { return true; }
  return [n.finished_at, n.finished].some((at) => typeof at === "string" && epochOf(at) !== null);
}

/** Pure status of one hold. Quota is never assumed restored and manual holds never release. */
export function holdStatus(run: RunState, n: any, nowMs: number, env: HoldEnv): HoldStatus | null {
  const h: TempHold | undefined = n.temp_hold;
  if (!h) return (n.hold ?? "") !== "" ? { kind: "legacy-manual", expired: false, action: "keep-manual", detail: String(n.hold) } : null;
  const expired = nowMs >= h.expires_at_ms;
  const mk = (action: HoldAction, detail: string): HoldStatus => {
    const live = action === "release" ? env.boundJob?.(n) : null;
    return live ? { kind: h.kind, expired, action: "job-live-keep", detail: `live job ${live}: no retry` } : { kind: h.kind, expired, action, detail };
  };
  if (h.kind === "manual") return mk("keep-manual", "manual hold: only the owner releases it");
  if (h.kind === "quota") return expired ? mk("needs-quota-check", "TTL passed; quota is not assumed restored, release explicitly") : mk("wait", "waiting for quota");
  if (h.kind === "dependency") {
    const open = blockersOf(run as any, n, env.settled);
    return open.length ? mk("wait-dependency", `open: ${open.join(",")}`) : mk("release", "dependencies settled");
  }
  if (h.kind === "missing_input") {
    // A relative path has no stable base across restarts: it counts as missing, never as present.
    const miss = (h.inputs ?? []).filter((p) => !isAbsolute(p) || !env.fileExists(p));
    return miss.length ? mk("wait-input", `missing: ${miss.join(",")}`) : mk("release", "inputs present");
  }
  // stale and timed: only the TTL releases them, and a live or unknown job is checked first.
  if (!expired) return mk("wait", `${h.kind} hold within TTL`);
  const js = env.jobState(n);
  if (js === "running") return mk("job-live-keep", "job still live: no retry");
  if (js === null && n.job_id && !previousAttemptEnded(n)) {
    return mk("job-live-keep", "job state unknown (no job record): no retry");
  }
  return mk("release", js ? `job ${js}` : "no job");
}

function defaultEnv(home: string, run: RunState): HoldEnv {
  return {
    // `blockersOf` already checks status and a covered node's replacement.
    settled: () => true,
    boundJob: (n) => boundLiveJob(home, `${run.run_id}/${n.id}`),
    fileExists: (p) => existsSync(p),
    jobState: (n) => (n.job_id ? jobStatus(paths.jobs(home), String(n.job_id)) : null),
  };
}

function boundLiveJob(home: string, binding: string): string | null {
  const jobs = paths.jobs(home);
  if (!existsSync(jobs)) return null;
  return readdirSync(jobs).find((job) => {
    const node = join(jobs, job, "node");
    return existsSync(node) && readFileSync(node, "utf8").trim() === binding && jobStatus(jobs, job) === "running";
  }) ?? null;
}

/** Applies the decisions to the run in memory. Returns the events; an empty list means nothing changed. */
function applyHolds(run: RunState, nowMs: number, env: HoldEnv): { events: any[]; dirty: boolean } {
  const events: any[] = [];
  let dirty = false;
  for (const n of run.nodes) {
    const h: TempHold | undefined = n.temp_hold;
    if (!h || n.status !== "waiting") continue;
    const s = holdStatus(run, n, nowMs, env)!;
    if (s.action !== "release" && h.action !== s.action) { h.action = s.action; dirty = true; }
    const ev = (kind: string, note: string) => events.push({ at: nowIso(), kind, node: n.id, from: null, to: null, note, by: "node-recovery" });
    if (s.action === "release") {
      n.temp_hold = null;
      n.updated = nowIso();
      ev("hold-released", `${h.kind}: ${s.detail}`);
      continue;
    }
    if (s.expired && h.kind !== "manual" && h.expired_at_ms === undefined) {
      h.expired_at_ms = nowMs;
      n.updated = nowIso();
      ev("hold-expired", `${h.kind}: ${s.detail}`);
    }
    // Still held: schedule the next check, never past the TTL while it is ahead.
    if (nowMs < h.next_check_ms) continue; // status is cheap and always read; the schedule moves only when due
    const every = Math.max(1000, h.check_every_ms ?? Math.max(1000, h.next_check_ms - h.set_at_ms));
    const next = nowMs + every;
    const target = nowMs < h.expires_at_ms ? Math.min(next, h.expires_at_ms) : next;
    if (target !== h.next_check_ms) { h.next_check_ms = target; dirty = true; }
  }
  return { events, dirty };
}

/** Watchdog entry. Cheap unlocked check first; the locked pass rechecks on fresh state and writes only on a change. */
export function reconcileNodeHolds(runId: string, nowMs: number): Promise<number> {
  return reconcileAsync(orchHome(), runId, nowMs);
}

export async function reconcileAsync(home: string, runId: string, nowMs: number): Promise<number> {
  const pre = await loadRun(home, runId);
  if (!pre) return 0;
  const first = applyHolds(structuredClone(pre), nowMs, defaultEnv(home, pre));
  if (first.events.length === 0 && !first.dirty) return 0;
  const lock = await acquireLock(home, `run-${runId}`, 100, 50);
  if (!lock) return 0;
  try {
    const run = await loadRun(home, runId);
    if (!run) return 0;
    const { events, dirty } = applyHolds(run, nowMs, defaultEnv(home, run));
    if (events.length === 0 && !dirty) return 0;
    await saveRun(home, runId, run);
    if (events.length) await appendEvents(home, runId, events);
    return events.length;
  } finally {
    await lock.release();
  }
}

const SAFE_ACTION: Record<HoldAction, string> = {
  wait: "wait for the next check",
  release: "released at the next check",
  "keep-manual": "keep: only the owner releases it (node unhold)",
  "needs-quota-check": "check the provider quota, then node unhold",
  "job-live-keep": "wait for the live job to end; do not start another",
  "wait-dependency": "wait: released when the dependencies settle",
  "wait-input": "provide the missing input files",
};

export function holdSafeAction(h: TempHold): string {
  if (h.kind === "quota" && (h.action ?? "wait") === "wait") return "wait for the quota to reset; only node unhold releases it";
  return SAFE_ACTION[h.action ?? (h.kind === "manual" ? "keep-manual" : "wait")];
}

/** Dispatch and retry gate: a temporary hold blocks the start. Manual overrides are --force or `node unhold`. */
export function tempHoldBlock(n: any): string | null {
  const h: TempHold | undefined = n?.temp_hold;
  return h ? `${h.kind} hold (owner ${h.owner}): ${h.reason}; ${holdSafeAction(h)}` : null;
}

export function previousJobBlock(home: string, n: Record<string, unknown>): string | null {
  if (!n?.job_id) return null;
  const js = jobStatus(paths.jobs(home), String(n.job_id));
  if (js === "running") return `previous job ${n.job_id} is still running`;
  if (js === null && !previousAttemptEnded(n)) {
    return `previous job ${n.job_id} has no job record (state unknown)`;
  }
  return null;
}

const USAGE_HOLD = "dispatch.ts node hold <run-id> <node-id> --kind stale|timed|dependency|manual|missing_input|quota --reason T --owner O --ttl 10m [--next-check 2m] [--input a,b]";
const USAGE_UNHOLD = "dispatch.ts node unhold <run-id> <node-id> --reason T   (releases a temporary hold; quota and manual holds only by this call)";

async function mutate(runId: string, fn: (run: RunState) => string | null, event: (run: RunState) => any): Promise<number> {
  const home = orchHome();
  const lock = await acquireLock(home, `run-${runId}`, 150, 200);
  if (!lock) { console.error(`run ${runId}: state is locked by another writer`); return 75; }
  try {
    const run = await loadRun(home, runId);
    if (!run) { console.error(`run ${runId}: unknown run`); return 2; }
    const err = fn(run);
    if (err) { console.error(err); return 2; }
    await saveRun(home, runId, run);
    await appendEvents(home, runId, [event(run)]);
    return 0;
  } finally {
    await lock.release();
  }
}

export async function nodeHold(args: string[]): Promise<number> {
  const [runId, id] = args;
  if (!runId || !id || id.startsWith("-")) { console.error(`usage: ${USAGE_HOLD}`); return 2; }
  const h = parseHoldArgs(args.slice(2), Date.now());
  if (typeof h === "string") { console.error(`node hold: ${h}\nusage: ${USAGE_HOLD}`); return 2; }
  return mutate(runId, (run) => {
    const n = run.nodes.find((x) => x.id === id);
    if (!n) return `node hold: unknown node ${id}`;
    if (n.status !== "waiting") return `node hold: ${id} is ${n.status}; only a waiting node can be held`;
    if (startInProgress(n)) return `node hold: ${id} is starting; stop the job once it runs`;
    const live = boundLiveJob(orchHome(), `${runId}/${id}`);
    if (live) return `node hold: ${id} has a starting or live job ${live}; stop it first`;
    if (n.temp_hold) return `node hold: ${id} already has a ${n.temp_hold.kind} hold (owner ${n.temp_hold.owner}); unhold it first`;
    n.temp_hold = h;
    n.updated = nowIso();
    return null;
  }, () => ({ at: nowIso(), kind: "hold", node: id, from: null, to: null, note: `${h.kind} until ${new Date(h.expires_at_ms).toISOString()}: ${h.reason}`, by: h.owner }));
}

export async function nodeUnhold(args: string[]): Promise<number> {
  const [runId, id] = args;
  const ri = args.indexOf("--reason");
  const reason = ri >= 0 ? (args[ri + 1] ?? "").trim() : "";
  if (!runId || !id || id.startsWith("-") || !reason) { console.error(`usage: ${USAGE_UNHOLD}`); return 2; }
  return mutate(runId, (run) => {
    const n = run.nodes.find((x) => x.id === id);
    if (!n) return `node unhold: unknown node ${id}`;
    if (!n.temp_hold) return `node unhold: ${id} has no temporary hold (a legacy --hold is cleared with node update --clear-hold)`;
    n.temp_hold = null;
    n.updated = nowIso();
    return null;
  }, () => ({ at: nowIso(), kind: "hold-released", node: id, from: null, to: null, note: `explicit: ${reason}`, by: "operator" }));
}
