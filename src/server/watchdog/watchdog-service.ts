import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { startDeployWatch } from "../build/deploy-watch";
import { startLlmHubWatch } from "../build/llm-hub-watch";
import { makeSessionIdle } from "./session-idle";
import { createHash } from "node:crypto";
import { join } from "node:path";

import type { RunHealth } from "../../shared/types/run-health";
import { RECONCILE_MS } from "../runs/run-reconciler";

/** Wait before a batch of due `run sync` runs starts, so runs inspected in the same sweep share one process. */
export const SYNC_BATCH_WAIT_MS: number = 200;
import type { WatchdogAction, WatchdogCounters, WatchdogFlag, WatchdogRule, WatchdogStatus } from "../../shared/types/watchdog";
import { isEngineNode, loopOfRun } from "../../shared/engine-node";
import { serviceProblem } from "../../../skills/orch/core/adapters/opencode-service.ts";
import { reconcileNodeHolds } from "../../../skills/orch/core/runs/node-recovery.ts";
import { dispatchPath } from "../dispatch-path";
import { orchPaths } from "../files/paths";
import { healthWatcherFor } from "../health/health-watcher";
import { nextNodeEpoch, nodeStateKey } from "../../shared/node-state-key";
import { attemptCount } from "../../shared/attempt-count";
import { countPendingAsks, isOpenOrchestratorQuestion } from "../runs/coordinator-state";
import { RunEngine, type Starter } from "../runs/auto-dispatch";
import { listRuns } from "../runs/runs-reader";
import { flagCleared, nodeStateOf, settledFor, writeFlags, type ProjectionNodeInput } from "../../../skills/orch/core/runs/projection";
import { activeWaits, type WatchdogWait } from "../../../skills/orch/core/runs/watchdog-wait";
import { coordinatorRouted, GOAL_ACTION_LIMIT, ZERO_RUNNING_BACKOFF_MS, hasHeldTells, hasStalePendingTells, claimGoalSlots, readGoalAcks, readGoalStalls, type GoalStall, type GoalStallState, type GoalStalls } from "./goal-loop";

/**
 * The one watchdog: every deterministic babysitting step for orch runs, in one place. It owns the
 * auto-dispatch RunEngine (event-driven: fs.watch on each running run's state.json, plus the
 * engine's 30 s sweep) and inspects every state the engine reads. Rules, all skipped for a paused
 * or stopped run:
 *  - lost: a running node whose job process (or session, by the health verdict) has been dead for
 *    2 minutes gets `node update ... error --error "process died"` and one `node retry`, then a flag.
 *  - stalled: a running node the health watcher calls stalled (or, without a verdict, idle past
 *    stall_minutes) is flagged amber and reported once per episode.
 *  - A node whose job pid answers, or whose job log grew since the last look or within the window,
 *    is never lost or stalled: the job folder wins over owner events and health verdicts.
 *  - unverified: a node seen turning done without a non-empty handoff.md (the agent ended its turn early)
 *    gets `node retry --early-end`: the same session is resumed with a "continue and write handoff.md" message
 *    (an adapter without resume restarts with the original prompt). At most 2 resumes per node (`node.resumes`);
 *    after that the node is marked error "ended early without handoff" and flagged.
 *  - Loop and watch ticks (nodes the loop engine made, any node of a `loop-` run, any node whose loop is stopped)
 *    are exempt from every rule above that retries or verifies: the loop decides whether another tick runs.
 *  - infra-retry: a node seen turning error with an infrastructure error (dispatch exit, model
 *    unavailable, process died, job vanished) gets one `node retry`. Test failures are never retried.
 *  - cli-source: a node seen turning error with a CLI or source runtime error is flagged and reported
 *    to the run coordinator with `node tell`. It is never retried.
 *  - starting: a node dispatched (running, segment open) with no started_at for STARTING_AFTER_MS
 *    is marked error "stuck starting" (an infrastructure failure) and gets one `node retry`.
 *  - finish: an auto_dispatch run whose nodes are done and requirements terminal gets `run gate`.
 *  - owners: `node bind-owners --run <run>` at most once per sweep interval while a node runs or
 *    finished within the last 10 minutes, and once per run as a backfill (claim `owners-backfill`).
 *    It links each dispatched job to its opencode session and fills model, tier, usage and cost.
 * Every action appends one JSON line to `<home>/watchdog/actions.log`. Once-only markers are
 * exclusive-create claim files under `<home>/watchdog/<run>/claims/`, so a restart or a second
 * server never repeats an action. Run state changes only through `dispatch.ts`.
 */

export const LOST_AFTER_MS: number = 120_000;
export const STALL_MIN_DEFAULT: number = 15;
/** The coordinator sweep runs at most this often per run. */
const COORD_EVERY_MS = 20_000;
const GHOST_SCAN_MS = 30_000;
/** The supervisor terminal cleanup pass (`herdr cleanup --apply`) runs at most this often. */
export const CLEANUP_EVERY_MS: number = 60_000;
/** Takeover steps (`run heal`, `run advance`) run at most this often per run while no orchestrator is reachable. */
export const TAKEOVER_EVERY_MS: number = 20_000;
/** Retries of a node the takeover owns before it is replaced (same as `run watch`). */
export const TAKEOVER_MAX_ATTEMPTS: number = 5;

/** A node still `starting` (dispatched, no real activity) after this long is retried once. */
export const STARTING_AFTER_MS: number = 180_000;
export const OWNERS_EVERY_MS: number = 30_000;
/** Resumes of a node that ended early (done, no handoff.md) before the watchdog gives up. */
const WAKE_TRANSIENT_RC = 75; // keep equal to dispatch.ts WAKE_TRANSIENT_RC
const MAX_EARLY_END_RESUMES: number = 2;
export const EARLY_END_MESSAGE: string = "You ended early. Read your task and handoff notes, continue, and write handoff.md in $ORCH_NODE_OUT before you finish";
const OWNERS_RECENT_MS: number = 600_000;
const LAST_ACTIONS: number = 50;
const LOG_TAIL_BYTES: number = 512 * 1024;
export const GOAL_STALL_AFTER_MS: number = 120_000;
export const GOAL_NUDGE_BACKOFF_MS: readonly number[] = [120_000, 300_000, 900_000, 1_800_000];

interface FoundGoalStall {
  kind: GoalStall;
  signature: string;
  since: number;
  message: string;
}

const INFRA_ERROR: RegExp = /stuck starting|dispatch exit|exit=unknown|model (is )?(unavailable|not available)|process died|job vanished|job (is )?gone/i;
const CLI_SOURCE_ERROR: RegExp = /ReferenceError|TypeError|SyntaxError|Cannot find module|is not defined|(?:usage|dispatch)\.ts/i;
const TEST_FAILURE: RegExp = /tests? fail|failing tests?|test(s)? did not pass|assertion/i;

interface WatchNode {
  state_epoch?: string;
  id: string;
  status?: string;
  job_id?: string | null;
  owner_kind?: string | null;
  owner_id?: string | null;
  /** "job": the session was linked from the node's own job; liveness stays with the job. */
  owner_bind?: string | null;
  /** Timing (core/state/timing.ts): set at dispatch, at the first real activity, and an open segment. */
  dispatched_at?: string | null;
  started_at?: string | null;
  seg_open?: boolean | null;
  error?: string | null;
  out_dir?: string | null;
  updated?: string | null;
  attempts?: unknown[] | null;
  attempt_count?: number | null;
  /** Set when the loop or watch engine made the node (`node add --origin`), or the loop that owns it. */
  origin?: string | null;
  loop_id?: string | null;
  /** Early-end resumes done so far (`node retry --early-end` counts them). */
  resumes?: number | null;
  /** The open question for the user (`node update --needs-user`); set on a blocked-user node. */
  hold?: string | null;
  temp_hold?: unknown;
  needs_user?: string | null;
  next_retry_at?: string | null;
  limit_reached?: unknown;
  /** Set by `node update done --force`: a person closed the node, so a missing handoff never resumes it. */
  forced_done?: string | null;
  /** Set by `run sync`: the node's result is recorded but its job still lives with an idle log (`node reap`). */
  stuck_after_result?: { job?: string; since?: string; idle_min?: number } | null;
}

function retryArgs(runId: string, node: WatchNode): string[] {
  // Starting/lost first transition running -> error. Only an early end can resume from done.
  const status = node.status === "done" ? "done" : "error";
  const source = node.status === "running" ? { ...node, status, state_epoch: nextNodeEpoch(node) } : node;
  return ["node", "retry", runId, node.id, "--auto", "--expected-attempt", String(attemptCount(node)), "--expected-status", status, "--expected-state", nodeStateKey(source)];
}

interface JobEvidence {
  job: string | null;
  exists: boolean;
  ended: boolean;
  pid: number | null;
  /** null: no pid file. */
  pidAlive: boolean | null;
  logMs: number | null;
  logGrew: boolean;
}

interface WatchRun {
  watchdog_waits?: WatchdogWait[];
  status?: string;
  paused?: boolean;
  stopped?: boolean;
  muted?: boolean;
  auto_dispatch?: boolean;
  nodes?: WatchNode[];
  edges?: [string, string][];
  coordinator?: { session_id?: unknown; unreachable?: unknown } | null;
  idle_autopilot?: boolean;
  goal_file?: string;
  /** Temporary automation pause (core/runs/automation-pause.ts): `until` is epoch ms. */
  automation_pause?: { until?: number } | null;
}

export interface WatchdogOptions {
  /** Spawns `dispatch.ts <args>` for the watchdog's own actions; exit code back. */
  run?: Starter;
  /** Reads the stale-shared-service problem (tests). Default: opencode-service.ts serviceProblem. */
  serviceProblem?: () => string | null;
  /** Passed to the RunEngine as its starter (tests). */
  engineStart?: Starter;
  now?: () => Date;
  log?: (line: string) => void;
  /** The latest health verdicts of a run; default: the server's health watcher cache. */
  health?: (runId: string) => RunHealth | null;
  /** Whether a pid answers; default: kill(pid, 0). */
  pidAlive?: (pid: number) => boolean;
  lostAfterMs?: number;
  /** Time a node may stay `starting` before the watchdog retries it; default STARTING_AFTER_MS. */
  startingAfterMs?: number;
  /** Least time between two `node bind-owners` calls for one run; default OWNERS_EVERY_MS. */
  ownersEveryMs?: number;
  /** Whether a session-only orchestrator (`orchestrator register --session`) is alive; default: its announce activity file is fresh. */
  sessionAlive?: (sessionId: string) => boolean;
  /** Whether a registered session is idle past settings.orchestrator_idle_minutes with no live TUI; default: opencode db + ps. */
  sessionIdle?: (sessionId: string) => boolean;
  /** Whether a live `run watch` lock exists; test fixtures can model it directly. */
  watchAlive?: (runId: string) => boolean;
}

/** A session counts as alive while its `<home>/activity/<sid>.json` was written in the last SESSION_ALIVE_MS (as `coordSessionAlive`). */
export const SESSION_ALIVE_MS: number = 120_000;

/**
 * True when the run has no reachable orchestrator: none was ever registered (`coordinator` null), or the
 * registered one is unreachable. Only then does the supervisor take over.
 */
export function orchestratorAbsent(
  state: { coordinator?: { session_id?: unknown; unreachable?: unknown; transport?: unknown } | null; harness_session?: string | null },
  sessionAlive: (sessionId: string) => boolean = () => false,
  sessionIdle: (sessionId: string) => boolean = () => false,
): boolean {
  const coord = state.coordinator;
  if (coord === undefined || coord === null) return true;
  const registered = typeof coord.session_id === "string" ? coord.session_id : "";
  // Registered with `--session` only (no terminal): present while that session is alive.
  if (coord.transport === "session") return registered === "" || !sessionAlive(registered);
  const active = typeof state.harness_session === "string" ? state.harness_session : "";
  // The registered session is the active one: present unless it is idle (no activity, no live TUI holds it).
  if (registered !== "" && registered === active) return sessionIdle(registered);
  return (coord.unreachable ?? null) !== null;
}

export function isCliSourceError(error: string | null | undefined): boolean {
  return typeof error === "string" && error !== "" && CLI_SOURCE_ERROR.test(error);
}

/** Infra error, never a test failure: the only errors the watchdog retries by itself. */
export function isInfraError(error: string | null | undefined): boolean {
  if (typeof error !== "string" || error === "") {
    return false;
  }
  return INFRA_ERROR.test(error) && !TEST_FAILURE.test(error);
}

// checkRecovery rejects these conditional writes under the run lock, before any mutation.
// A hold can clear before the child exits. Preserve that specific refusal across the numeric
// Starter boundary, without treating other exit-2 errors (including stale state) as retryable.
const HELD_BEFORE_WRITE = -2;
export const spawnWatchdogDispatch: Starter = async (args, home) => {
  const conditional = args[0] === "node" && ["update", "started", "replace"].includes(args[1] ?? "") && args.includes("--expected-state");
  const proc = Bun.spawn([process.execPath, dispatchPath(), ...args], {
    env: { ...process.env, HARNESS_ORCH_HOME: home, ORCH_EVENT_BY: "watchdog", ORCH_NO_ANNOUNCE: "1", ORCH_LOAD_GATE: "1", ORCH_AUTO_DISPATCH: "1", ORCH_SERVICE_START: "1" },
    stdin: "ignore",
    stdout: "ignore",
    stderr: conditional ? "pipe" : "ignore",
  });
  const [rc, error] = await Promise.all([proc.exited, conditional ? new Response(proc.stderr).text() : undefined]);
  if (rc === 2 && error?.trim() === `node ${args[3]}: held, paused or over its limit`) return HELD_BEFORE_WRITE;
  return rc;
};

function defaultPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && "code" in err && err.code === "EPERM";
  }
}

/** True for a node made by `node replace` (id ends in `-r<N>`). */
export function isReplacement(nodeId: string): boolean {
  return /-r\d+$/.test(nodeId);
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

function mtimeMs(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** The node's output folder: its `out_dir`, or `<home>/runs/<run>/out/<node>`. */
function nodeOutDir(home: string, runId: string, node: WatchNode): string {
  return typeof node.out_dir === "string" && node.out_dir !== "" ? node.out_dir : join(home, "runs", runId, "out", node.id);
}

/** True when the node's `handoff.md` exists and is not empty. */
function handoffPresent(home: string, runId: string, node: WatchNode): boolean {
  try {
    return statSync(join(nodeOutDir(home, runId, node), "handoff.md")).size > 0;
  } catch {
    return false;
  }
}

function emptyCounters(): WatchdogCounters {
  return { lost: 0, stalled: 0, unverified: 0, cli_source: 0, retried: 0, flagged: 0, finished: 0 };
}

export function watchdogDir(home: string): string {
  return join(home, "watchdog");
}

export function actionsLog(home: string): string {
  return join(watchdogDir(home), "actions.log");
}

/** settings.stall_minutes from profiles.json, ORCH_STALL_MIN first; 15 by default. */
export function stallMinutes(home: string, env: Record<string, string | undefined> = process.env): number {
  const fromEnv = Number(env["ORCH_STALL_MIN"]);
  if (env["ORCH_STALL_MIN"] !== undefined && Number.isInteger(fromEnv) && fromEnv > 0) {
    return fromEnv;
  }
  try {
    const settings = (JSON.parse(readFileSync(join(home, "profiles.json"), "utf8")) as { settings?: Record<string, unknown> }).settings;
    const v = settings?.["stall_minutes"];
    return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : STALL_MIN_DEFAULT;
  } catch {
    return STALL_MIN_DEFAULT;
  }
}

function tailLines(path: string): string[] {
  let fd: number | null = null;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n").filter((l) => l.trim() !== "");
    return start > 0 ? lines.slice(1) : lines;
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

/** True when everything written after `offset` is the silent-run alert and its delivery receipts. */
function onlySilenceAlert(path: string, offset: number): boolean {
  let fd: number | null = null;
  try {
    const size = statSync(path).size;
    if (size <= offset || size - offset > LOG_TAIL_BYTES) { return false; }
    const buf = Buffer.alloc(size - offset);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, buf.length, offset);
    return buf.toString("utf8").split("\n").filter((line) => line.trim() !== "").every((line) => {
      const event = JSON.parse(line) as Record<string, unknown>;
      const note = String(event.note);
      return event.kind === "message" && ((event.from === "watchdog" && note.startsWith("silent-run:")) ||
        (event.from === "orch" && /^m\d+(,m\d+)* to coordinator\b/.test(note)));
    });
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

function counterFor(rule: WatchdogRule, action: string): keyof WatchdogCounters | null {
  if (action === "flag") {
    return rule === "stalled" ? "stalled" : "flagged";
  }
  if (action.startsWith("node retry")) {
    return "retried";
  }
  if (rule === "finish") {
    return "finished";
  }
  if (rule === "lost") {
    return "lost";
  }
  if (rule === "unverified") {
    return "unverified";
  }
  if (rule === "cli-source") {
    return "cli_source";
  }
  return null;
}

const REQ_CLOSED = ["done", "superseded", "waived"];

const IDLE_AUTOPILOT_RETRY_MS = 15 * 60_000;
const PENDING_TELL_MIN_AGE_MS = 60_000;

/** A hold reason shown in a wake: one line, no control characters, capped, so it cannot inject text or flood a tell. */
function safeReason(v: unknown): string {
  if (typeof v !== "string") return "";
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return t ? ` [reason: ${t}]` : "";
}

export class WatchdogService {
  readonly engine: RunEngine;
  /** Pending actions, so tests can await them. */
  readonly inflight = new Set<Promise<void>>();
  private readonly runDispatch: Starter;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private readonly health: (runId: string) => RunHealth | null;
  private readonly pidAlive: (pid: number) => boolean;
  private readonly lostAfterMs: number;
  private readonly startingAfterMs: number;
  private readonly ownersEveryMs: number;
  private readonly sessionAlive: (sessionId: string) => boolean;
  private readonly sessionIdle: (sessionId: string) => boolean;
  private readonly watchAlive: (runId: string) => boolean;
  /** Last settled-run signature per run: the close step reruns only when the run changed. */
  private readonly gateSig = new Map<string, string>();
  private readonly reconciledAt = new Map<string, number>();
  private readonly reconcileBusy = new Set<string>();
  private readonly coordAt = new Map<string, number>();
  private readonly coordBusy = new Set<string>();
  /** Last `node bind-owners` start per run, and the runs with one in flight. */
  private readonly ownersAt = new Map<string, number>();
  private readonly ownersBusy = new Set<string>();
  private readonly deadSince = new Map<string, { state: string; since: number }>();
  /** Last silent-run nudge per run: the events.jsonl mtime and size it covers. */
  private readonly silentNudged = new Map<string, { mtime: number; size: number }>();
  /** Last seen job log size per `<run>/<node>/<job>`, to tell a growing log from a quiet one. */
  private readonly logSize = new Map<string, number>();
  private readonly lastStatus = new Map<string, Map<string, string>>();
  private readonly busy = new Set<string>();
  private readonly flags = new Map<string, WatchdogFlag & { status: string }>();
  private readonly actions: WatchdogAction[] = [];
  private readonly counters = new Map<string, WatchdogCounters>();
  private startedAt: string | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private stopDeployWatch: (() => void) | null = null;
  private stopLlmHubWatch: (() => void) | null = null;
  private cleanupBusy = false;
  private readonly serviceProblemFn: () => string | null;

  constructor(readonly home: string, opts: WatchdogOptions = {}) {
    this.runDispatch = opts.run ?? spawnWatchdogDispatch;
    this.serviceProblemFn = opts.serviceProblem ?? serviceProblem;
    this.now = opts.now ?? ((): Date => new Date());
    this.log = opts.log ?? ((line) => void process.stderr.write(`watchdog: ${line}\n`));
    this.pidAlive = opts.pidAlive ?? defaultPidAlive;
    this.lostAfterMs = opts.lostAfterMs ?? LOST_AFTER_MS;
    this.startingAfterMs = opts.startingAfterMs ?? STARTING_AFTER_MS;
    this.ownersEveryMs = opts.ownersEveryMs ?? OWNERS_EVERY_MS;
    this.sessionAlive = opts.sessionAlive ?? ((sid): boolean => {
      const at = mtimeMs(join(home, "activity", `${sid}.json`));
      return at !== null && this.now().getTime() - at < SESSION_ALIVE_MS;
    });
    this.sessionIdle = opts.sessionIdle ?? makeSessionIdle(home, { now: this.now });
    this.watchAlive = opts.watchAlive ?? ((runId): boolean => this.watchPidAlive(runId));
    const paths = orchPaths(home);
    this.health = opts.health ?? ((runId): RunHealth | null => healthWatcherFor(paths).latest(runId)?.health ?? null);
    this.engine = new RunEngine(home, {
      ...(opts.engineStart === undefined ? {} : { start: opts.engineStart }),
      now: this.now,
      onState: (runId, state) => this.inspect(runId, state as WatchRun),
    });
    this.loadLog();
  }

  private serviceTimer: ReturnType<typeof setInterval> | null = null;
  private lastServiceProblem: string | null = null;

  /** Reports a stale shared opencode service once per distinct problem, with the fix. Never restarts it. */
  checkService(): void {
    let problem: string | null = null;
    try { problem = this.serviceProblemFn(); } catch { return; }
    if (problem === this.lastServiceProblem) return;
    this.lastServiceProblem = problem;
    if (problem) this.record({ at: this.now().toISOString(), run: "-", node: null, rule: "service", action: "report", detail: problem, rc: null });
  }

  begin(): void {
    this.startedAt = this.now().toISOString();
    if (process.env["ORCH_DEPLOY_WATCH"] !== "0") {
      this.checkService();
      this.serviceTimer = setInterval(() => this.checkService(), 600_000);
    }
    this.engine.begin();
    this.cleanupTimer = setInterval(() => this.cleanupPass(), CLEANUP_EVERY_MS);
    if (process.env["ORCH_DEPLOY_WATCH"] !== "0") {
      this.stopDeployWatch = startDeployWatch(this.home);
      this.stopLlmHubWatch = startLlmHubWatch(this.home);
    }
  }

  stop(): void {
    if (this.serviceTimer !== null) clearInterval(this.serviceTimer);
    this.serviceTimer = null;
    this.stopDeployWatch?.();
    this.stopDeployWatch = null;
    this.stopLlmHubWatch?.();
    this.stopLlmHubWatch = null;
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.syncFlushTimer !== null) clearTimeout(this.syncFlushTimer);
    this.syncFlushTimer = null;
    this.syncQueue.clear();
    this.engine.stop();
  }

  /**
   * Supervisor terminal cleanup: `dispatch.ts herdr cleanup --apply`, which closes only tabs with no live work
   * and sends stale node messages to the orchestrator. The command re-checks its own plan before it acts.
   */
  private cleanupPass(): void {
    if (this.cleanupBusy) {
      return;
    }
    this.cleanupBusy = true;
    const p = this.runDispatch(["herdr", "cleanup", "--apply"], this.home)
      .then((rc) => {
        if (rc !== 0) {
          this.log(`herdr cleanup rc=${rc}`);
        }
      })
      .catch((err: unknown) => this.log(`herdr cleanup failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.cleanupBusy = false;
        this.inflight.delete(p);
      });
    this.inflight.add(p);
  }


  /** Runs every rule over one run's state. Called by the engine on each state.json change and sweep. */
  inspect(runId: string, state: WatchRun): void {
    const nodes = state.nodes ?? [];
    const prev = this.lastStatus.get(runId);
    this.lastStatus.set(runId, new Map(nodes.map((n) => [n.id, n.status ?? ""])));
    if (state.status !== "running" || state.paused === true || state.stopped === true) {
      this.forgetDead(runId);
      return;
    }
    this.dropStaleFlags(runId, nodes);
    state = this.expirePause(runId, state);
    const healthById = new Map((this.health(runId)?.nodes ?? []).map((n) => [n.id, n]));
    for (const node of nodes) {
      if (this.busy.has(`${runId}/${node.id}`)) {
        continue;
      }
      if (this.engineOwned(runId, node) || node.hold || node.temp_hold || node.needs_user?.trim() || node.limit_reached) {
        this.deadSince.delete(`${runId}/${node.id}`);
        continue;
      }
      const from = prev?.get(node.id);
      const turned = (to: string): boolean => node.status === to && from !== undefined && from !== to;
      const verdict = healthById.get(node.id)?.health ?? null;
      if (node.status === "running") {
        if (this.checkStarting(runId, node)) {
          continue;
        }
        const ev = this.jobEvidence(runId, node);
        this.checkLiveness(runId, node, verdict, ev);
        this.checkStall(runId, node, verdict, healthById.get(node.id)?.idle_min ?? null, ev);
        this.checkStuckAfterResult(runId, node);
        continue;
      }
      this.deadSince.delete(`${runId}/${node.id}`);
      if (turned("done")) {
        this.checkHandoff(runId, node);
      } else if (turned("error")) {
        if ((node.error ?? "") === "ended early without handoff") {
          this.checkHandoff(runId, node);
        }
        this.checkInfraError(runId, node);
      } else if (node.status === "error" && this.retryDue(node)) {
        // A missed transition or a transient refusal can recover after backoff. Claims bound each attempt.
        if (node.error === "ended early without handoff") { this.checkHandoff(runId, node, true); }
        else if (isInfraError(node.error)) { this.checkInfraError(runId, node); }
      }
    }
    // Node holds are reconciled before scheduling. The helper may rewrite state.json, so the rest of the tick
    // waits for it and rereads the state: a hold that expired here lets its node run in this same tick.
    // The tick's own actions are queued after the await, so this promise settles only when they have too.
    const p = this.afterHolds(runId, state)
      .then(async () => { await Promise.all([...this.inflight].filter((q) => !this.holdTicks.has(q))); })
      .catch((err: unknown) => this.log(`inspect ${runId} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { this.holdTicks.delete(p); this.inflight.delete(p); });
    this.holdTicks.add(p);
    this.inflight.add(p);
  }

  /** Pending post-hold passes; they never wait on each other. */
  private readonly holdTicks = new Set<Promise<void>>();

  private async afterHolds(runId: string, before: WatchRun): Promise<void> {
    const nowMs = this.now().getTime();
    let released = 0;
    try {
      released = await reconcileNodeHolds(runId, nowMs);
    } catch (err) {
      // Not swallowed: recorded as an action and logged, then scheduling goes on with the state as read.
      const detail = err instanceof Error ? err.message : String(err);
      this.log(`reconcileNodeHolds ${runId} failed: ${detail}`);
      this.record({ at: this.now().toISOString(), run: runId, node: null, rule: "goal", action: "reconcileNodeHolds", detail, rc: 1 });
    }
    const state = this.freshState(runId, before);
    if (state.status !== "running" || state.paused === true || state.stopped === true) return;
    const nodes = state.nodes ?? [];
    if (released > 0) this.log(`${runId}: ${released} node hold event(s) reconciled; scheduling on fresh state`);
    this.checkGoalStalls(runId);
    this.checkSilentRun(runId);
    this.checkFinish(runId, state, nodes);
    this.checkSettled(runId, state, nodes);
    if (orchestratorAbsent(state, (sid) => this.sessionAlive(sid), (sid) => this.sessionIdle(sid))) {
      this.takeover(runId, nodes);
    }
    this.syncRun(runId);
    this.syncCoordinator(runId, state);
  }

  /** State as on disk now; the given state when it cannot be read. */
  private freshState(runId: string, fallback: WatchRun): WatchRun {
    try {
      return JSON.parse(readFileSync(join(this.home, "runs", runId, "state.json"), "utf8")) as WatchRun;
    } catch (err) {
      this.log(`cannot read state for ${runId}: ${err instanceof Error ? err.message : String(err)}`);
      return fallback;
    }
  }

  private activeGoalState(runId: string): WatchRun | null {
    const state = this.freshState(runId, {});
    if (!state || state.status !== "running" || state.paused || state.stopped || state.muted) { return null; }
    return state;
  }

  private automationPaused(state: WatchRun): boolean {
    return (state.automation_pause?.until ?? 0) > this.now().getTime();
  }

  private mayAdvance(state: WatchRun): boolean {
    return state.auto_dispatch !== false && !this.automationPaused(state);
  }

  /** An expired automation pause is ended through the run-level command (idempotent under the run lock, so a restart,
   * a second server or a concurrent tick restores once). Only the switches saved at pause time come back. */
  private expirePause(runId: string, state: WatchRun): WatchRun {
    const until = state.automation_pause?.until;
    if (typeof until !== "number" || until > this.now().getTime()) return state;
    if (this.busy.has(`${runId}/automation-expire`)) return state;
    this.chain(runId, "automation-expire", async () => {
      await this.act(runId, null, "goal", ["run", "automation-pause", runId, "--expire"], `automation pause expired at ${new Date(until).toISOString()}`);
    });
    return state;
  }

  /**
   * Supervisor takeover, for a run with no reachable orchestrator. Only deterministic steps:
   *  - blocked-user nodes stay untouched; their question is queued once for the next orchestrator (`node tell`).
   *  - error nodes that no other rule owns get `node retry`, then `node replace` after TAKEOVER_MAX_ATTEMPTS.
   *  - `run heal` creates the gap nodes and closes the gate. With `auto_dispatch`, `run advance` dispatches the
   *    ready nodes, runs the gate and finishes the run. Throttled per run; each action is one actions.log line.
   * Never answers a question, clears needs_user, or approves a destructive or outward-facing step.
   */
  private takeover(runId: string, nodes: WatchNode[]): void {
    for (const node of nodes) {
      if (node.status === "blocked-user") {
        this.queueQuestion(runId, node);
      } else if (node.status === "error" && !this.engineOwned(runId, node)) {
        this.takeoverRetry(runId, node);
      }
    }
  }

  private claimQuestion(runId: string, nodeId: string, question: string): boolean {
    const digest = createHash("sha1").update(question.trim()).digest("hex").slice(0, 12);
    return this.claim(runId, `blocked-${nodeId}@${digest}`);
  }

  private queueQuestion(runId: string, node: WatchNode): void {
    const question = (node.needs_user ?? "").trim();
    if (question === "" || !this.claimQuestion(runId, node.id, question)) {
      return;
    }
    const text = `Node ${node.id} is blocked-user and waits for the user: ${question}`;
    this.chain(runId, node.id, async () => {
      await this.act(runId, node.id, "takeover", ["node", "tell", runId, "coordinator", text, "--from", "watchdog"], "question queued for the next orchestrator");
    });
  }

  private takeoverRetry(runId: string, node: WatchNode): void {
    if (node.hold || node.temp_hold || node.needs_user?.trim() || node.limit_reached) { return; }
    const error = node.error ?? "";
    // Owned by other rules: early end (unverified), CLI or source errors (routed to the orchestrator), infra errors (infra-retry), test failures (never retried).
    if (error === "ended early without handoff" || isCliSourceError(error) || isInfraError(error) || TEST_FAILURE.test(error)) {
      return;
    }
    if (this.busy.has(`${runId}/${node.id}`)) {
      return;
    }
    if (node.next_retry_at && !this.retryDue(node)) { return; }
    const attempts = attemptCount(node);
    const claim = `takeover-${node.id}@${attempts}`;
    if (!this.claim(runId, claim)) {
      return;
    }
    const replace = attempts >= TAKEOVER_MAX_ATTEMPTS;
    // A replacement that fails again is not replaced: that grew chains like x-r2-r2-r2-r2. The user decides.
    if (replace && isReplacement(node.id)) {
      const reason = `replacement ${node.id} failed after ${attempts} attempts: ${error || "no error text"}`;
      this.chain(runId, node.id, async () => {
        const rc = await this.act(runId, node.id, "takeover", ["node", "update", runId, node.id, "blocked-user", "--needs-user", reason, "--expected-state", nodeStateKey(node)], "replacement failed again: needs the user");
        this.releaseIfHeld(runId, node, claim, rc);
        // A competing queueQuestion can observe the block before this command returns.
        if (rc !== 0 || !this.claimQuestion(runId, node.id, reason)) return;
        await this.act(runId, node.id, "takeover", ["node", "tell", runId, "coordinator", `Node ${node.id} is blocked-user: ${reason}`, "--from", "watchdog"], "orchestrator told");
      });
      return;
    }
    this.chain(runId, node.id, async () => {
      if (replace) {
        const rc = await this.act(runId, node.id, "takeover", ["node", "replace", runId, node.id, "--expected-state", nodeStateKey(node)], `${attempts} attempts used: same goal and profile in a new node`);
        this.releaseIfHeld(runId, node, claim, rc);
      } else {
        const rc = await this.act(runId, node.id, "takeover", retryArgs(runId, node), `attempt ${attempts + 1} of ${TAKEOVER_MAX_ATTEMPTS}: ${error}`);
        if (rc === WAKE_TRANSIENT_RC) { this.releaseClaim(runId, claim); }
      }
    });
  }

  private takeoverSteps(runId: string, advance: boolean): void {
    this.chain(runId, "takeover-steps", async () => {
      const state = this.activeGoalState(runId);
      if (!state || this.automationPaused(state) || !orchestratorAbsent(state, this.sessionAlive, this.sessionIdle)) { return; }
      await this.act(runId, null, "takeover", ["run", "heal", runId], "orchestrator absent: gap nodes, gate, finish");
      if (!advance) { return; }
      const current = this.activeGoalState(runId);
      if (current?.auto_dispatch === true && this.mayAdvance(current) && orchestratorAbsent(current, this.sessionAlive, this.sessionIdle)) {
        await this.act(runId, null, "takeover", ["run", "advance", runId], "orchestrator absent: dispatch ready nodes, gate, finish");
      }
    });
  }

  /** A node the loop engine made, or one whose loop is stopped: never verified, never retried. */
  private engineOwned(runId: string, node: WatchNode): boolean {
    if (isEngineNode(runId, node)) {
      return true;
    }
    const loop = loopOfRun(runId);
    return loop !== null && this.loopStopped(loop);
  }

  private loopStopped(loopId: string): boolean {
    const st = readText(join(this.home, "loops", loopId, "state.json"));
    if (st === null) {
      return false;
    }
    try {
      const status = (JSON.parse(st) as { status?: string }).status;
      return status === "stopped" || status === "done" || status === "failed";
    } catch {
      return false;
    }
  }

  /** Coordinator failover: `run messages <run> retry` (heartbeat, repoint, redeliver), throttled per run. Runs only
   * while the coordinator is unreachable, asks are pending, or the delivery gate holds a tell ("held: …"). */
  private syncCoordinator(runId: string, state: WatchRun): void {
    const coord = state.coordinator;
    if (coord === undefined || coord === null) {
      return;
    }
    const nowMs = this.now().getTime();
    const last = this.coordAt.get(runId);
    if (this.coordBusy.has(runId) || (last !== undefined && nowMs - last < COORD_EVERY_MS)) {
      return;
    }
    const pending = countPendingAsks(orchPaths(this.home).runs, runId) > 0 || hasHeldTells(join(this.home, "runs", runId, "inbox", "orch")) || hasStalePendingTells(join(this.home, "runs", runId, "inbox", "orch"), nowMs, PENDING_TELL_MIN_AGE_MS);
    if ((coord.unreachable ?? null) === null && !pending) {
      return;
    }
    this.coordAt.set(runId, nowMs);
    this.coordBusy.add(runId);
    const p = this.runDispatch(["run", "messages", runId, "retry"], this.home)
      .then((rc) => this.record({ at: this.now().toISOString(), run: runId, node: null, rule: "coordinator", action: "run messages", detail: "orchestrator sweep", rc }))
      .catch((err: unknown) => this.log(`coordinator sweep ${runId} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.coordBusy.delete(runId);
        this.inflight.delete(p);
      });
    this.inflight.add(p);
  }

  /** Runs due a `run sync`, flushed together: one `run sync-batch` process for every due run, not one process per run. */
  private readonly syncQueue = new Set<string>();
  private syncFlushTimer: ReturnType<typeof setTimeout> | null = null;

  private syncRun(runId: string): void {
    const now = this.now().getTime();
    const last = this.reconciledAt.get(runId) ?? 0;
    if (this.reconcileBusy.has(runId) || this.syncQueue.has(runId) || now - last < RECONCILE_MS) return;
    this.reconciledAt.set(runId, now);
    this.syncQueue.add(runId);
    if (this.syncFlushTimer === null) this.syncFlushTimer = setTimeout(() => this.flushSync(), SYNC_BATCH_WAIT_MS);
  }

  private flushSync(): void {
    this.syncFlushTimer = null;
    const ids = [...this.syncQueue];
    this.syncQueue.clear();
    if (ids.length === 0) return;
    for (const id of ids) this.reconcileBusy.add(id);
    const p = this.runDispatch(["run", "sync-batch", ...ids, "--no-retry", "--verify-owners", "--lock"], this.home)
      .then((rc) => { if (rc !== 0) this.log(`run sync-batch ${ids.join(",")} rc=${rc}`); })
      .catch((err: unknown) => this.log(`run sync-batch ${ids.join(",")} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { for (const id of ids) this.reconcileBusy.delete(id); this.inflight.delete(p); });
    this.inflight.add(p);
  }

  /**
   * Binds jobs to their sessions and fills node figures: `node bind-owners`, throttled per run. That
   * also runs `node selections` (effort, actual model, role, tier from the hub) for running nodes,
   * and once for finished ones.
   */
  private syncOwners(runId: string, nodes: WatchNode[]): void {
    const nowMs = this.now().getTime();
    const last = this.ownersAt.get(runId);
    if (this.ownersBusy.has(runId) || (last !== undefined && nowMs - last < this.ownersEveryMs)) {
      return;
    }
    const recent = nodes.some((n) => n.status === "running"
      || ((n.status === "done" || n.status === "error") && nowMs - (Date.parse(n.updated ?? "") || 0) < OWNERS_RECENT_MS));
    if (!recent && !this.claim(runId, "owners-backfill")) {
      return;
    }
    this.ownersAt.set(runId, nowMs);
    this.ownersBusy.add(runId);
    const p = this.runDispatch(["node", "bind-owners", "--run", runId], this.home)
      .then((rc) => {
        if (rc !== 0) {
          this.log(`node bind-owners --run ${runId} rc=${rc}`);
        }
      })
      .catch((err: unknown) => this.log(`node bind-owners --run ${runId} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.ownersBusy.delete(runId);
        this.inflight.delete(p);
      });
    this.inflight.add(p);
  }

  /** True when the node is still starting (so the liveness and stall rules do not apply yet). */
  private checkStarting(runId: string, node: WatchNode): boolean {
    if (node.seg_open !== true || (node.started_at ?? null) !== null || typeof node.dispatched_at !== "string") {
      return false;
    }
    const waited = this.now().getTime() - (Date.parse(node.dispatched_at) || 0);
    if (waited < this.startingAfterMs) {
      return true;
    }
    // The job folder wins: a live pid or a log written in the last 2 minutes means the agent works, so the
    // node is running, not stuck. Stamp started_at through `node started` instead of calling it an error.
    const ev = this.jobEvidence(runId, node);
    if (ev.pidAlive === true || this.logActive(ev, 120_000)) {
      const claim = `started-${node.id}@${attemptCount(node)}`;
      if (this.claim(runId, claim)) {
        this.chain(runId, node.id, async () => {
          const rc = await this.act(runId, node.id, "starting", ["node", "started", runId, node.id, "--expected-state", nodeStateKey(node)], "job alive, stamped started_at");
          this.releaseIfHeld(runId, node, claim, rc);
        });
      }
      return false;
    }
    const detail = `starting for ${Math.round(waited / 1000)}s with no activity`;
    this.recoverRunning(runId, node, "starting", detail);
    return true;
  }

  private checkLiveness(runId: string, node: WatchNode, verdict: string | null, ev: JobEvidence): void {
    const key = `${runId}/${node.id}`;
    const why = this.deadReason(node, verdict, ev);
    if (why === null) {
      this.deadSince.delete(key);
      return;
    }
    const nowMs = this.now().getTime();
    const previous = this.deadSince.get(key);
    const state = nodeStateKey(node);
    if (previous?.state !== state) {
      this.deadSince.set(key, { state, since: nowMs });
      return;
    }
    const { since } = previous;
    if (nowMs - since < this.lostAfterMs) {
      return;
    }
    this.deadSince.delete(key);
    this.recoverRunning(runId, node, "lost", `${why}, dead for ${Math.round((nowMs - since) / 1000)}s`);
  }

  private recoverRunning(runId: string, node: WatchNode, rule: "lost" | "starting", detail: string): void {
    const claim = `${rule}-${node.id}@${attemptCount(node)}`;
    if (!this.claim(runId, claim)) return;
    const retryClaim = `retry-${node.id}`;
    const retry = this.claim(runId, retryClaim);
    const error = rule === "lost" ? "process died" : "stuck starting";
    this.chain(runId, node.id, async () => {
      const rc = await this.act(runId, node.id, rule, ["node", "update", runId, node.id, "error", "--error", error, "--expected-state", nodeStateKey(node)], detail);
      if (rc !== 0) {
        // Release our unused retry first, before a second service can reclaim the write.
        if (retry) this.releaseClaim(runId, retryClaim);
        this.releaseIfHeld(runId, node, claim, rc);
        return;
      }
      if (!retry) {
        this.flag(runId, node.id, rule, `${detail}; retry already used`, "error");
        return;
      }
      const result = await this.act(runId, node.id, rule, retryArgs(runId, node), "one automatic retry");
      if (result === WAKE_TRANSIENT_RC) this.releaseClaim(runId, retryClaim);
    });
  }

  /**
   * What the node's job folder says, read fresh on every inspection. A job's own pid and log are
   * the ground truth for a pid-owned node: owner events can be silent while the job works.
   */
  private jobEvidence(runId: string, node: WatchNode): JobEvidence {
    const job = typeof node.job_id === "string" && node.job_id !== "" ? node.job_id : null;
    if (job === null) {
      return { job: null, exists: false, ended: false, pid: null, pidAlive: null, logMs: null, logGrew: false };
    }
    const dir = join(this.home, "jobs", job);
    const exists = mtimeMs(dir) !== null;
    const pid = Number(readText(join(dir, "pid")));
    const hasPid = Number.isInteger(pid) && pid > 0;
    let logMs: number | null = null;
    let size: number | null = null;
    try {
      const st = statSync(existsSync(join(dir, "log.plain")) ? join(dir, "log.plain") : join(dir, "log"));
      logMs = st.mtimeMs;
      size = st.size;
    } catch {
      // no log yet
    }
    const key = `${runId}/${node.id}/${job}`;
    const before = this.logSize.get(key);
    if (size === null) {
      this.logSize.delete(key);
    } else {
      this.logSize.set(key, size);
    }
    return {
      job,
      exists,
      ended: exists && readText(join(dir, "exit_code")) !== null,
      pid: hasPid ? pid : null,
      pidAlive: hasPid ? this.pidAlive(pid) : null,
      logMs,
      logGrew: size !== null && before !== undefined && size !== before,
    };
  }

  /** The job log grew since the last inspection, or was written within `windowMs`. */
  private logActive(ev: JobEvidence, windowMs: number): boolean {
    return ev.logGrew || (ev.logMs !== null && this.now().getTime() - ev.logMs < windowMs);
  }

  /** Why a running node's owner is gone, or null while it lives (or nothing says otherwise). */
  private deadReason(node: WatchNode, verdict: string | null, ev: JobEvidence): string | null {
    // A live job pid or a growing job log always wins over owner events and health verdicts.
    if (ev.pidAlive === true || this.logActive(ev, this.lostAfterMs)) {
      return null;
    }
    if (ev.job !== null && ((node.owner_kind ?? "job") === "job" || node.owner_bind === "job")) {
      if (!ev.exists) {
        return `job ${ev.job} vanished`;
      }
      if (ev.ended) {
        return null; // ended: `run sync` (the reconciler) records the result
      }
      if (ev.pidAlive === false) {
        return `job ${ev.job} process ${ev.pid ?? "?"} died`;
      }
    }
    return verdict === "dead" ? `owner ${node.owner_id ?? node.job_id ?? "?"} is gone` : null;
  }

  private checkStall(runId: string, node: WatchNode, verdict: string | null, idleMin: number | null, ev: JobEvidence): void {
    const stallMs = stallMinutes(this.home) * 60_000;
    // A job whose pid answers or whose log is still growing is working, whatever the owner events say.
    const working = ev.pidAlive === true || this.logActive(ev, stallMs);
    let stalled = !working && verdict === "stalled";
    let idle = idleMin;
    if (!working && verdict === null) {
      const last = Math.max(ev.logMs ?? 0, Date.parse(node.updated ?? "") || 0);
      if (last > 0) {
        idle = Math.floor((this.now().getTime() - last) / 60_000);
        stalled = this.now().getTime() - last >= stallMs;
      }
    }
    const key = `${runId}/${node.id}/stalled`;
    if (!stalled) {
      this.flags.delete(key);
      return;
    }
    if (this.flags.has(key)) {
      return;
    }
    this.flag(runId, node.id, "stalled", `idle ${idle ?? "?"} min`, "running");
  }

  /** silent: the run has active nodes but its events.jsonl was not written for stall_minutes. Nudges the coordinator
   * once per silent episode (the alert's own events do not start a new one), so a run nobody watches is woken up. */
  private checkSilentRun(runId: string): void {
    const events = join(this.home, "runs", runId, "events.jsonl");
    const mtime = mtimeMs(events);
    if (mtime === null) { return; }
    const quietMs = this.now().getTime() - mtime;
    const previous = this.silentNudged.get(runId);
    if (quietMs < stallMinutes(this.home) * 60_000 || previous?.mtime === mtime) { return; }
    const size = statSync(events).size;
    if (previous && onlySilenceAlert(events, previous.size)) {
      this.silentNudged.set(runId, { mtime, size });
      return;
    }
    const current = this.activeGoalState(runId);
    if (!current || mtimeMs(events) !== mtime) { return; }
    const nodes = current.nodes ?? [];
    const held = new Set(this.schedulerView(runId, current, nodes).waitingOn.map((w) => w.node.id));
    if (!nodes.some((n) => ["running", "dispatching"].includes(n.status ?? "") || (n.status === "waiting" && !held.has(n.id)))) { return; }
    this.silentNudged.set(runId, { mtime, size });
    if (!this.claim(runId, `silent@${Math.floor(mtime)}`)) { return; }
    const min = Math.floor(quietMs / 60_000);
    this.chain(runId, "silent", async () => {
      await this.act(runId, null, "silent", ["node", "tell", runId, "coordinator", `silent-run: no run events for ${min} min while nodes are active; check the run`, "--from", "watchdog"], `no events for ${min} min`);
    });
  }

  /** Reports a node `run sync` marked finished-but-alive (`stuck_after_result`); only `node reap` or the user ends it. */
  private checkStuckAfterResult(runId: string, node: WatchNode): void {
    const key = `${runId}/${node.id}/stuck-after-result`;
    const mark = node.stuck_after_result;
    if (!mark) {
      if (this.flags.delete(key)) this.persistFlags();
      return;
    }
    if (this.flags.has(key)) {
      return;
    }
    this.flag(runId, node.id, "stuck-after-result", `result recorded, job ${mark.job ?? node.job_id ?? "?"} alive, log idle ${mark.idle_min ?? "?"} min: dispatch.ts node reap ${runId} ${node.id}`, "running");
  }

  private retryDue(node: WatchNode): boolean {
    // No deadline yet means auto-retry has not scheduled the backoff: wait for it, never bypass it.
    const t = Date.parse(node.next_retry_at ?? "");
    return !Number.isNaN(t) && t <= this.now().getTime();
  }

  private checkHandoff(runId: string, node: WatchNode, wake = false): void {
    if (handoffPresent(this.home, runId, node) || (node.status === "done" && node.forced_done)) {
      return;
    }
    const dir = nodeOutDir(this.home, runId, node);
    const attempt = attemptCount(node);
    if (!this.claim(runId, `unverified-${node.id}@${attempt}`)) {
      return;
    }
    const resumes = typeof node.resumes === "number" ? node.resumes : 0;
    if (resumes >= MAX_EARLY_END_RESUMES) {
      this.chain(runId, node.id, async () => {
        const rc = await this.act(runId, node.id, "unverified", ["node", "update", runId, node.id, "error", "--force", "--error", "ended early without handoff", "--expected-state", nodeStateKey(node)], `${dir}/handoff.md missing or empty after ${resumes} resumes`);
        if (rc !== 0) { return; }
        this.flag(runId, node.id, "unverified", `ended early without handoff.md after ${resumes} resumes`, "error");
      });
      return;
    }
    this.chain(runId, node.id, async () => {
      const rc = await this.act(
        runId,
        node.id,
        "unverified",
        [...retryArgs(runId, node), "--early-end", ...(wake ? ["--wake"] : []), EARLY_END_MESSAGE],
        `${dir}/handoff.md missing or empty: resume ${resumes + 1} of ${MAX_EARLY_END_RESUMES} (same session)`,
      );
      // A transient refusal (slot, live job, breaker) spends no claim: the next tick checks again.
      if (rc === WAKE_TRANSIENT_RC) this.releaseClaim(runId, `unverified-${node.id}@${attempt}`);
    });
  }

  private checkInfraError(runId: string, node: WatchNode): void {
    if (isCliSourceError(node.error)) {
      this.routeCliSourceError(runId, node);
      return;
    }
    if (!isInfraError(node.error) || (node.next_retry_at && !this.retryDue(node))) {
      return;
    }
    const attempt = attemptCount(node);
    if (!this.claim(runId, `infra-${node.id}@${attempt}`)) {
      return;
    }
    if (!this.claim(runId, `retry-${node.id}`)) {
      this.flag(runId, node.id, "infra-retry", `${node.error ?? ""}; retry already used`, "error");
      return;
    }
    this.chain(runId, node.id, async () => {
      const rc = await this.act(runId, node.id, "infra-retry", retryArgs(runId, node), node.error ?? "");
      if (rc === WAKE_TRANSIENT_RC) {
        this.releaseClaim(runId, `retry-${node.id}`);
        this.releaseClaim(runId, `infra-${node.id}@${attempt}`);
      }
    });
  }

  private readRequirements(runId: string): Array<{ id: string; status: string; nodes: string[]; text: string; reopened: number }> {
    const raw = readText(join(this.home, "runs", runId, "requirements.json"));
    if (raw === null) return [];
    try {
      const value = JSON.parse(raw) as { requirements?: unknown[] };
      return (Array.isArray(value.requirements) ? value.requirements : []).flatMap((item) => {
        if (typeof item !== "object" || item === null) return [];
        const req = item as Record<string, unknown>;
        return [{ id: String(req.id ?? "?"), status: String(req.status ?? "open"), nodes: Array.isArray(req.nodes) ? req.nodes.map(String) : [], text: String(req.text ?? ""), reopened: Number(req.reopened) || 0 }];
      });
    } catch {
      return [];
    }
  }

  private pendingAskFiles(runId: string): Array<{ id: string; from: string; text: string; at: number }> {
    const dir = join(this.home, "runs", runId, "inbox", "orch");
    if (!existsSync(dir)) return [];
    const out: Array<{ id: string; from: string; text: string; at: number }> = [];
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
      const raw = readText(join(dir, name));
      if (raw === null) continue;
      try {
        const msg = JSON.parse(raw) as Record<string, unknown>;
        if (!isOpenOrchestratorQuestion(msg)) continue;
        out.push({ id: String(msg.id ?? name), from: String(msg.from ?? "?"), text: String(msg.text ?? ""), at: Date.parse(String(msg.created_at ?? msg.at ?? "")) || statSync(join(dir, name)).mtimeMs });
      } catch {
        // Ignore malformed inbox entries; the inbox command reports them separately.
      }
    }
    return out;
  }

  private watchPidAlive(runId: string): boolean {
    const raw = readText(join(this.home, "locks", `run-watch-${runId}.pid`));
    const pid = Number(raw ?? "");
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /** Ready nodes by the scheduler's own rule (skills/orch/core/runs/projection.ts nodeStateOf), split by state. */
  private schedulerView(runId: string, state: WatchRun, nodes: WatchNode[]): { ready: WatchNode[]; needsPrompt: WatchNode[]; waitingOn: Array<{ node: WatchNode; state: string; blockedBy: string[] }> } {
    const input = nodes.map((n) => ({ ...(n as object), has_prompt_file: existsSync(join(this.home, "runs", runId, "prompts", `${n.id}.md`)) })) as unknown as ProjectionNodeInput[];
    const run = { nodes: input, edges: state.edges ?? [] };
    const settled = settledFor(nodes as unknown as Array<{ id: string; finished?: unknown }>, (id) => existsSync(join(this.home, "runs", runId, "out", id, "handoff.md")));
    const ready: WatchNode[] = [];
    const needsPrompt: WatchNode[] = [];
    const waitingOn: Array<{ node: WatchNode; state: string; blockedBy: string[] }> = [];
    for (const n of nodes) {
      const r = nodeStateOf(run, input.find((i) => i.id === n.id)!, { settled });
      const st = r.state;
      if (st === "held" || st === "blocked") waitingOn.push({ node: n, state: st, blockedBy: r.blocked_by });
      if (st === "ready" || st === "queued") ready.push(n);
      else if (st === "needs-prompt") needsPrompt.push(n);
    }
    return { ready, needsPrompt, waitingOn };
  }

  private checkGoalStalls(runId: string): void {
    const dir = join(watchdogDir(this.home), runId);
    const actions = claimGoalSlots(this.home, dir, (file) => {
      const state = this.activeGoalState(runId);
      if (!state) { return null; }
      return this.planGoalSlots(runId, state, file, readGoalAcks(dir));
    });
    for (const act of actions) { act(); }
  }

  private autopilotEnabled(runId: string, state: WatchRun): boolean {
    if (this.automationPaused(state)) { return false; }
    return state.idle_autopilot ?? (Boolean(state.goal_file) || this.readRequirements(runId).some((r) => ["in_progress", "partial", "partly"].includes(r.status)));
  }

  private goalWork(runId: string, nodes: WatchNode[], state: WatchRun) {
    const active = new Set(nodes.filter((n) => ["waiting", "running", "blocked-user"].includes(n.status ?? "")).map((n) => n.id));
    const unowned = this.readRequirements(runId).filter((r) => !["done", "superseded", "waived"].includes(r.status) && !r.nodes.some((id) => active.has(id)));
    const waits = activeWaits(state.watchdog_waits, this.now().getTime());
    const visible = unowned.filter((r) => !waits.requirements.has(r.id));
    return { active, unowned, visible, waits };
  }

  private zeroRunningSignature(nodes: WatchNode[], unowned: Array<{ id: string }>, view: ReturnType<WatchdogService["schedulerView"]>, acks: Map<string, string>, state: WatchRun): string | null {
    // Work no node represents (an open requirement, or a goal file with no node yet) that automation will not pick up.
    const orphaned = !this.mayAdvance(state) && (unowned.length > 0 || (nodes.length === 0 && Boolean(state.goal_file)));
    if (nodes.some((n) => n.status === "running" || n.status === "dispatching")) { return null; }
    if (!view.ready.length && !view.needsPrompt.length && !view.waitingOn.length && !orphaned) { return null; }
    // An ACK silences the specific ready notice, not the zero-running safety net.
    if (view.ready.length && acks.get("ready-undispatched") !== view.ready.map((n) => n.id).sort().join(",")) { return null; }
    if (view.needsPrompt.length && acks.get("ready-needs-prompt") !== view.needsPrompt.map((n) => n.id).sort().join(",")) { return null; }
    return `${unowned.map((r) => r.id).sort().join(",")}|${nodes.map((n) => `${n.id}:${n.status}`).sort().join(",")}`;
  }

  private planGoalSlots(runId: string, state: WatchRun, file: GoalStalls, acks: Map<string, string>) {
    const actions: Array<() => void> = [];
    const now = this.now().getTime();
    const nodes = state.nodes ?? [];
    const next: GoalStalls = { ...file, stalls: {} };
    const found: FoundGoalStall[] = [];
    const view = this.schedulerView(runId, state, nodes);
    const { ready, needsPrompt } = view;
    if (ready.length > 0) {
      found.push({ kind: "ready-undispatched", signature: ready.map((n) => n.id).sort().join(","), since: Math.min(...ready.map((n) => Date.parse(n.updated ?? "") || now)), message: `ready nodes are undispatched: ${ready.map((n) => n.id).join(",")}` });
    }
    if (needsPrompt.length > 0) {
      found.push({ kind: "ready-needs-prompt", signature: needsPrompt.map((n) => n.id).sort().join(","), since: Math.min(...needsPrompt.map((n) => Date.parse(n.updated ?? "") || now)), message: this.needsPromptMessage(runId, needsPrompt.map((n) => n.id)) });
    }
    const stalled = nodes.filter((n) => {
      if (n.status !== "running") return false;
      const evidence = this.jobEvidence(runId, n);
      if (evidence.pidAlive === true || this.logActive(evidence, stallMinutes(this.home) * 60_000)) return false;
      return this.now().getTime() - Math.max(Date.parse(n.updated ?? "") || 0, Date.parse(n.started_at ?? "") || 0) >= stallMinutes(this.home) * 60_000;
    });
    if (stalled.length > 0) found.push({ kind: "running-idle", signature: stalled.map((n) => n.id).sort().join(","), since: Math.min(...stalled.map((n) => Math.max(Date.parse(n.updated ?? "") || now, Date.parse(n.started_at ?? "") || now))), message: `running nodes exceeded idle limit: ${stalled.map((n) => n.id).join(",")}. Inspect and wake them: dispatch.ts run status ${runId}, then dispatch.ts node tell ${runId} <node> "continue your goal and report progress"` });
    // Kill switch: idle_autopilot false. Unset: on with a goal file or any partial requirement (in_progress/partial/partly).
    const autopilot = this.autopilotEnabled(runId, state);
    const { active, unowned: allUnowned, visible: unowned, waits } = this.goalWork(runId, nodes, state);
    // A wait controls delivery, not automatic repair. Keep the full heal signature while automation is on.
    const canAdvance = this.mayAdvance(state);
    const repair = canAdvance ? allUnowned : unowned;
    if ((canAdvance || !waits.run) && repair.length > 0) {
      const stall = this.unownedStall(runId, repair, file, next, now);
      // With the idle autopilot on, `run autopilot` owns open requirements and messages only the class D (waiting-input) items.
      if (stall.kind !== "requirements-waiting" || (!autopilot && !waits.run && repair.length === unowned.length)) {
        found.push(stall);
      }
    }
    this.checkIdleAutopilot(runId, state, nodes, file, next, now, autopilot, found, actions);
    const asksOpen = this.pendingAskFiles(runId).length > 0;
    // Nothing is waiting, running or blocked and every requirement is closed: the run is over. Name the exact close command and skip the watch nudge, because a run with no active node needs no watch.
    const finishable = active.size === 0 && allUnowned.length === 0 && !asksOpen && nodes.length > 0;
    if (finishable) found.push({ kind: "run-finishable", signature: "finish", since: now, message: `no node is active and every requirement is closed. Close the run now: dispatch.ts run finish ${runId} --status done --cover-stopped --reason "<why the stopped or errored nodes are superseded>". Do not answer this as stale.` });
    const goalOnly = nodes.length === 0 && Boolean(state.goal_file);
    const zeroSignature = this.zeroRunningSignature(nodes, unowned, view, acks, state);
    const waitingOnly = allUnowned.length > 0 && !unowned.length && !nodes.length;
    if (!finishable && (canAdvance || !waits.run) && !waitingOnly && zeroSignature !== null) {
      const stamps = nodes.map((n) => Math.max(Date.parse(n.updated ?? "") || 0, Date.parse(n.started_at ?? "") || 0)).filter((x) => x > 0);
      const heldOnly = view.ready.length === 0 && view.needsPrompt.length === 0 && view.waitingOn.length > 0;
      found.push({ kind: "zero-running-stall", signature: zeroSignature, since: stamps.length ? Math.max(...stamps) : now, message: `no node is running and the run is not finished (${view.ready.length} ready, ${view.waitingOn.length} held or blocked${heldOnly ? ", held only" : ""}, ${unowned.length} open requirement(s) without a node${goalOnly ? ", goal file work has no node" : ""}). Automation may be off. Schedule the ready nodes, release a scoped hold or start independent work now: dispatch.ts run status ${runId}` });
    }
    // A coordinator with a session, pane or terminal route is woken through that route: no watch nudge for it.
    if (!finishable && !this.watchAlive(runId) && !coordinatorRouted(state.coordinator)) {
      found.push({ kind: "watch-missing", signature: "run-watch", since: now, message: `run watch is not live. Start it: dispatch.ts run watch ${runId}` });
    }
    const asks = this.pendingAskFiles(runId);
    if (asks.length > 0) found.push({ kind: "ask-unanswered", signature: asks.map((a) => a.id).sort().join(","), since: Math.min(...asks.map((a) => a.at)), message: `open coordinator asks: ${asks.map((a) => `${a.id} from ${a.from}: ${a.text}`).join(" | ")}. Answer and dispatch follow-up: dispatch.ts run messages ${runId} retry` });

    for (const stall of found) {
      const old = file.stalls[stall.kind];
      const current: GoalStallState = old?.signature === stall.signature ? old : { signature: stall.signature, since: Math.min(stall.since, now), lastNudged: null, count: 0 };
      // Scheduler signatures include node IDs. A different ID alone must not repeat the same notice.
      if (old?.notifiedMessage !== undefined) { current.notifiedMessage = old.notifiedMessage; }
      next.stalls[stall.kind] = current;
      if ((stall.kind !== "ready-undispatched" && stall.kind !== "ready-needs-prompt" && now - current.since < GOAL_STALL_AFTER_MS) || (stall.kind !== "zero-running-stall" && acks.get(stall.kind) === stall.signature) || !this.goalDue(stall, current, now, canAdvance, waits.run)) {
        continue;
      }
      const contentGated = stall.kind === "zero-running-stall" || stall.kind === "requirements-unowned";
      const notify = !contentGated || (!waits.run && current.notifiedMessage !== stall.message && !(stall.kind === "requirements-unowned" && canAdvance));
      const notice = contentGated && notify ? { notifiedMessage: stall.message } : {};
      const healed = stall.kind === "requirements-unowned" && this.mayAdvance(state) ? { healedSignature: stall.signature, healedAt: now } : {};
      next.stalls[stall.kind] = { ...current, lastNudged: now, count: current.count + 1, ...healed, ...notice };
      actions.push(() => this.goalAct(runId, stall, current.count + 1, now, notify));
    }
    const takeoverDue = file.takeoverAt === undefined || now - file.takeoverAt >= TAKEOVER_EVERY_MS;
    if (takeoverDue && !this.busy.has(`${runId}/takeover-steps`) && !this.automationPaused(state) && orchestratorAbsent(state, this.sessionAlive, this.sessionIdle)) {
      next.takeoverAt = now;
      const mechanical = ["ready-undispatched", "zero-running-stall", "requirements-unowned"];
      const advancing = mechanical.some((kind) => next.stalls[kind]?.lastNudged === now);
      if (next.stalls["requirements-unowned"]?.lastNudged !== now || !this.mayAdvance(state)) {
        actions.push(() => this.takeoverSteps(runId, state.auto_dispatch === true && !advancing));
      }
    }
    return { next, actions };
  }

  /** run-idle-with-open-work: no node running, waiting or dispatching and an open requirement. Counted per tick in
   * goal-loop.json; on the 2nd consecutive tick with the same signature the watchdog runs `run autopilot` once
   * (deterministic: classes and actions in commands/idle-autopilot.ts). Off when the run's idle autopilot is off. */
  private checkIdleAutopilot(runId: string, state: WatchRun, nodes: WatchNode[], file: GoalStalls, next: GoalStalls, now: number, enabled: boolean, found: FoundGoalStall[], actions: Array<() => void>): void {
    if (!enabled) return;
    // Held and blocked waiting nodes do not move by themselves, so they never count as live work. Ready, queued and
    // needs-prompt nodes are the scheduler's (ready-undispatched covers them), so those still stop the idle pass.
    const view = this.schedulerView(runId, state, nodes);
    const heldIds = new Set(view.waitingOn.map((w) => w.node.id));
    if (nodes.some((n) => ["running", "dispatching"].includes(n.status ?? "") || (n.status === "waiting" && !heldIds.has(n.id)))) return;
    const open = this.readRequirements(runId).filter((r) => !["done", "superseded", "waived"].includes(r.status));
    if (open.length === 0) return;
    const signature = open.map((r) => `${r.id}:${r.status}`).sort().join(",") + "|" + nodes.length + "|" + view.waitingOn.map((w) => `${w.node.id}:${w.state}:${w.blockedBy.join("+")}:${w.node.hold ?? ""}:${w.node.needs_user ?? ""}`).sort().join(",");
    const old = file.stalls["run-idle-with-open-work"];
    const ticks = old?.signature === signature ? (old.ticks ?? 1) + 1 : 1;
    const current: GoalStallState = old?.signature === signature ? { ...old, ticks } : { signature, since: now, lastNudged: null, count: 0, ticks };
    next.stalls["run-idle-with-open-work"] = current;
    // One pass per signature was a missed wakeup: a pass that queued or failed left the run idle for hours with no retry.
    // Retry the same idempotent pass (it has its own attempt bound) up to GOAL_ACTION_LIMIT times, IDLE_AUTOPILOT_RETRY_MS apart.
    // Held or blocked nodes exist: the autopilot never releases them. Tell the coordinator once per blocker set what holds them.
    if (view.waitingOn.length > 0) {
      const list = view.waitingOn.map((w) => `${w.node.id} (${w.state}${w.blockedBy.length ? ` on ${w.blockedBy.join("+")}` : w.node.needs_user ? ": needs user" : ": hold"}${safeReason(w.node.hold)})`).sort().join(", ");
      found.push({ kind: "idle-held-blockers", signature: view.waitingOn.map((w) => `${w.node.id}:${w.state}:${w.blockedBy.join("+")}:${w.node.hold ?? ""}:${w.node.needs_user ?? ""}`).sort().join(",") + "|" + open.map((r) => `${r.id}:${r.status}`).sort().join(","), since: now, message: `run is idle: no node runs, only held or blocked nodes remain: ${list}. The watchdog never releases a hold. Review: dispatch.ts run status ${runId}; then invoke the orch skill to release a hold, answer the input, or start independent work now; do not only check status.` });
    }
    if (ticks < 2) return;
    const exhausted = current.count >= (GOAL_ACTION_LIMIT["run-idle-with-open-work"] ?? 1);
    if (current.count > 0 && current.lastNudged !== null && now - current.lastNudged < IDLE_AUTOPILOT_RETRY_MS) return;
    // Past the limit the pass is a recheck at the normal cadence: setup or breaker state may have changed. The count stays at
    // the limit (no budget spent); the pass keeps its own per-requirement attempt bound and never releases a hold.
    next.stalls["run-idle-with-open-work"] = { ...current, count: exhausted ? current.count : current.count + 1, lastNudged: now };
    actions.push(() => this.chain(runId, "idle-autopilot", async () => {
      const current = this.activeGoalState(runId);
      if (!current || !this.autopilotEnabled(runId, current)) { return; }
      const nodesNow = current.nodes ?? [];
      if (nodesNow.some((n) => n.status === "running" || n.status === "dispatching")) { return; }
      const viewNow = this.schedulerView(runId, current, nodesNow);
      if (viewNow.ready.length || viewNow.needsPrompt.length) { return; }
      await this.act(runId, null, "goal", ["run", "autopilot", runId], `run-idle-with-open-work: ${open.length} open requirement(s), no active node for ${ticks} ticks`);
    }));
  }

  /** requirements-unowned until this signature was healed, then requirements-waiting (a decision or external input).
   * The healed entry is carried into `next` unchanged, so the heal never repeats for the same signature. */
  private unownedStall(runId: string, unowned: Array<{ id: string; text: string }>, file: GoalStalls, next: GoalStalls, now: number): FoundGoalStall {
    const signature = unowned.map((r) => r.id).sort().join(",");
    const list = unowned.map((r) => `${r.id} (${r.text})`).sort().join("; ");
    const prior = file.stalls["requirements-unowned"];
    if (prior?.signature !== signature || prior.healedSignature !== signature) {
      return { kind: "requirements-unowned", signature, since: now, message: `open requirements have no ready/running node: ${list}` };
    }
    next.stalls["requirements-unowned"] = prior;
    return {
      kind: "requirements-waiting",
      signature,
      since: prior.healedAt ?? now,
      message: `these requirements wait on a decision or external input: ${list}. The watchdog already ran run heal and run advance; no heal is needed. Decide them, or acknowledge with: dispatch.ts watchdog ack ${runId} requirements-waiting`,
    };
  }

  /** The kind still has actions left for this signature, and its backoff step has passed. */
  private goalDue(stall: FoundGoalStall, current: GoalStallState, now: number, canAdvance: boolean, waiting: boolean): boolean {
    const { kind } = stall;
    if (!canAdvance && (kind === "requirements-unowned" || kind === "zero-running-stall")) {
      return current.notifiedMessage !== stall.message;
    }
    // Heal state, not the count: a goal-loop.json from before the heal rule has count 1 and no heal.
    if (kind === "requirements-unowned") {
      return current.healedSignature !== current.signature;
    }
    if (kind === "zero-running-stall") {
      if (!waiting && current.notifiedMessage !== stall.message) { return true; }
      const wait = ZERO_RUNNING_BACKOFF_MS[Math.min(current.count, ZERO_RUNNING_BACKOFF_MS.length - 1)] ?? 0;
      return current.lastNudged === null || now - current.lastNudged >= wait;
    }
    const limit = GOAL_ACTION_LIMIT[kind];
    if (limit !== null && current.count >= limit) {
      return false;
    }
    const delay = GOAL_NUDGE_BACKOFF_MS[Math.min(current.count, GOAL_NUDGE_BACKOFF_MS.length - 1)] ?? 0;
    return current.lastNudged === null || now - current.lastNudged >= delay;
  }

  private claimedGoalState(runId: string, stall: FoundGoalStall, at: number): WatchRun | null {
    const dir = join(watchdogDir(this.home), runId);
    const slot = readGoalStalls(dir).stalls[stall.kind];
    if (slot?.signature !== stall.signature || slot.lastNudged !== at) { return null; }
    const state = this.activeGoalState(runId);
    if (!state) { return null; }
    const acks = readGoalAcks(dir);
    if (stall.kind !== "zero-running-stall" && acks.get(stall.kind) === stall.signature) { return null; }
    const nodes = state.nodes ?? [];
    if (stall.kind === "ready-undispatched") {
      const ids = this.schedulerView(runId, state, nodes).ready.map((node) => node.id).sort();
      if (ids.join(",") !== stall.signature) { return null; }
    }
    if (["zero-running-stall", "requirements-unowned", "requirements-waiting"].includes(stall.kind)) {
      const { visible: unowned, unowned: all, waits } = this.goalWork(runId, nodes, state);
      const canAdvance = this.mayAdvance(state);
      if (waits.run && !canAdvance) { return null; }
      if (stall.kind !== "zero-running-stall") {
        return (canAdvance ? all : unowned).map((r) => r.id).sort().join(",") === stall.signature ? state : null;
      }
      const view = this.schedulerView(runId, state, nodes);
      if (this.zeroRunningSignature(nodes, unowned, view, acks, state) !== stall.signature) { return null; }
    }
    return state;
  }

  /** Mechanical stalls are fixed here; every other kind is told to the coordinator. */
  private goalAct(runId: string, stall: FoundGoalStall, attempt: number, at: number, notify: boolean): void {
    this.chain(runId, `goal-${stall.kind}`, async () => {
      const detail = `${stall.kind} ${attempt}: ${stall.message}`;
      // `run advance` starts nodes, so it runs only when the run's settings allow it (no live automation pause).
      // Otherwise ready work is told to the coordinator, never started behind the user's manual settings.
      const state = this.claimedGoalState(runId, stall, at);
      if (!state) { return; }
      const mayAdvance = this.mayAdvance(state);
      if (stall.kind === "ready-undispatched" && mayAdvance) {
        await this.act(runId, null, "goal", ["run", "advance", runId], detail);
        return;
      }
      if (stall.kind === "zero-running-stall" && mayAdvance) {
        // Retry scheduling on backoff, independently of whether there is a new notice.
        await this.act(runId, null, "goal", ["run", "advance", runId], detail);
        const latest = this.claimedGoalState(runId, stall, at);
        if (!latest || activeWaits(latest.watchdog_waits, this.now().getTime()).run) { return; }
      }
      if (stall.kind === "requirements-unowned" && mayAdvance) {
        await this.act(runId, null, "goal", ["run", "heal", runId], detail);
        const current = this.activeGoalState(runId);
        if (!current || !this.mayAdvance(current)) { return; }
        await this.act(runId, null, "goal", ["run", "advance", runId], detail);
        return;
      }
      if (!notify) { return; }
      let message = stall.message;
      if (stall.kind === "requirements-unowned") message += ` Automation is off: run heal and advance yourself (dispatch.ts run heal ${runId}) or turn it on.`;
      if (stall.kind === "ready-undispatched") message += ` Automation is paused: start them yourself (dispatch.ts run advance ${runId}) or turn it on.`;
      if (stall.kind === "ready-needs-prompt") {
        // Fresh state at delivery: a prompt stored (or the node started) since detection makes its id stale.
        const still = new Set(this.schedulerView(runId, state, state.nodes ?? []).needsPrompt.map((n) => n.id));
        const ids = stall.signature.split(",").filter((id) => still.has(id));
        if (!ids.length) { return; }
        message = this.needsPromptMessage(runId, ids);
      }
      await this.act(runId, null, "goal", ["node", "tell", runId, "coordinator", `${stall.kind}: ${message}`, "--from", "watchdog"], `goal stall nudge ${attempt}`);
    });
  }

  private needsPromptMessage(runId: string, ids: string[]): string {
    return `LOUD: ready nodes have NO stored prompt, so the scheduler can never start them: ${ids.join(",")}. Store one: dispatch.ts node dispatch ${runId} <node> "<prompt>" or recreate with node add --prompt.`;
  }

  private routeCliSourceError(runId: string, node: WatchNode): void {
    const attempt = (node.attempts ?? []).length;
    if (!this.claim(runId, `cli-source-${node.id}@${attempt}`)) {
      return;
    }
    const error = node.error ?? "";
    this.flag(runId, node.id, "cli-source", error, "error");
    const message = `Node ${node.id} failed with a CLI or source error. The watchdog did not retry it. Fix the source, then retry the node. Error: ${error}`;
    this.chain(runId, node.id, async () => {
      await this.act(runId, node.id, "cli-source", ["node", "tell", runId, "coordinator", message, "--from", "watchdog"], error);
    });
  }

  private checkFinish(runId: string, state: WatchRun, nodes: WatchNode[]): void {
    if (state.auto_dispatch !== true || nodes.length === 0 || !nodes.every((n) => n.status === "done")) {
      return;
    }
    if ([...this.busy].some((k) => k.startsWith(`${runId}/`))) {
      return;
    }
    const terminal = new Set(["done", "superseded", "waived"]);
    if (this.readRequirements(runId).some((req) => !terminal.has(req.status))) {
      return;
    }
    const sig = createHash("sha1").update(JSON.stringify(nodes)).digest("hex");
    if (!this.claim(runId, `finish-${sig}`)) return;
    this.chain(runId, "finish", async () => {
      await this.act(runId, null, "finish", ["run", "gate", runId], `all ${nodes.length} nodes done; requirements terminal: gate verifies before finish`);
    });
  }

  /**
   * Closing is the orchestrator's step, not a node. When every node is settled: a present orchestrator gets one
   * message ("run verify and finish"), an absent one (closed session) gets `run gate`, which runs verify and
   * finishes the run on pass or marks it blocked on fail. It repeats only when the settled nodes changed.
   */
  private checkSettled(runId: string, state: WatchRun, nodes: WatchNode[]): void {
    const settled = nodes.length > 0 && nodes.every((n) => n.status === "done" || n.status === "skipped" || n.status === "covered");
    if (!settled || state.status !== "running" || state.paused === true || state.stopped === true) {
      this.gateSig.delete(runId);
      return;
    }
    if ([...this.busy].some((k) => k.startsWith(`${runId}/`))) {
      return;
    }
    // Auto-dispatch completion is owned by checkFinish, which verifies before closing.
    if (state.auto_dispatch === true && nodes.every((n) => n.status === "done")) {
      return;
    }
    const absent = orchestratorAbsent(state, (sid) => this.sessionAlive(sid), (sid) => this.sessionIdle(sid));
    const open = this.readRequirements(runId).filter((r) => !REQ_CLOSED.includes(r.status));
    const nextOpen = open.every((r) => r.status === "implemented" || r.status === "verifying") ? "verify" : "handle";
    // Canonical signature: stable sorted id/status/attempt/verdict and open requirement id/status. Timestamps, heartbeats and notes are left out.
    const verdictOf = (n: WatchNode): string => {
      const r = (n as { result?: { verdict?: unknown } | null }).result;
      return typeof r?.verdict === "string" ? r.verdict : "";
    };
    // Closed: the original [absent, nodes, []] form, so persisted settled.json survives upgrade. Open: only open requirements, the action and their linked nodes count; unrelated node churn does not.
    const byId = (x: unknown[], y: unknown[]) => String(x[0]).localeCompare(String(y[0]));
    const nodeSig = (list: WatchNode[]) => list.map((n) => [n.id, n.status, attemptCount(n), verdictOf(n)]).sort(byId);
    const linked = new Set(open.flatMap((r) => r.nodes));
    const sig = createHash("sha1")
      .update(JSON.stringify(open.length > 0
        ? ["open", nextOpen, open.map((r) => [r.id, r.status, r.reopened]).sort(byId), nodeSig(nodes.filter((n) => linked.has(n.id)))]
        : [absent, nodeSig(nodes), []]))
      .digest("hex");
    if (this.gateSig.get(runId) === undefined) {
      this.gateSig.set(runId, this.readSettledSig(runId) ?? "");
    }
    if (this.gateSig.get(runId) === sig) {
      return;
    }
    const previous = this.gateSig.get(runId) ?? "";
    this.gateSig.set(runId, sig);
    const done = (rc: number): void => {
      if (rc === 0) {
        this.writeSettledSig(runId, sig);
      } else {
        if (this.gateSig.get(runId) === sig) {
          this.gateSig.set(runId, previous); // delivery failed: try again on the next tick (unless a newer tick moved on)
        }
      }
    };
    if (open.length > 0) {
      // Settled nodes do not mean the run is done: name the open requirements and the next action instead.
      const list = open.map((r) => `${r.id} (${r.status})`).join(", ");
      const next = open.every((r) => r.status === "implemented" || r.status === "verifying")
        ? "get each one verified by another node: run verify"
        : "handle each open requirement: start a node for it or close it with req status";
      this.chain(runId, "settled", async () => {
        const rc = await this.act(runId, null, "gate", ["node", "tell", runId, "coordinator", `not finished: requirements open: ${list}. Next: ${next}.`, "--from", "watchdog"], `every node settled but ${open.length} requirement(s) open`);
        done(rc);
        if (rc === 0) {
          // Auto-log the false ping as a finding in the run's retro (read by the run-end self-review).
          await this.act(runId, null, "gate", ["run", "finding", runId, "false-settled-ping", "watchdog would have said all nodes settled with open requirements: " + list], "false settled ping logged");
        }
      });
      return;
    }
    this.chain(runId, "settled", async () => {
      if (absent) {
        done(await this.act(runId, null, "gate", ["run", "gate", runId], "every node settled and no orchestrator: watchdog ran verify"));
      } else {
        done(await this.act(runId, null, "gate", ["node", "tell", runId, "coordinator", "all nodes settled: run verify and finish", "--from", "watchdog"], "every node settled: orchestrator told"));
      }
    });
  }

  private settledFile(runId: string): string {
    return join(watchdogDir(this.home), runId, "settled.json");
  }

  private readSettledSig(runId: string): string | null {
    try {
      const v = JSON.parse(readFileSync(this.settledFile(runId), "utf8")) as { sig?: unknown };
      return typeof v.sig === "string" ? v.sig : null;
    } catch {
      return null;
    }
  }

  /** Only the last successful notification is kept, so A-B-A notifies again. */
  private writeSettledSig(runId: string, sig: string): void {
    try {
      mkdirSync(join(watchdogDir(this.home), runId), { recursive: true });
      writeFileSync(this.settledFile(runId), JSON.stringify({ sig, at: this.now().toISOString() }));
    } catch (err) {
      this.log(`settled sig write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Return only this write's claim. Never replay the old argv: a new inspection must qualify again. */
  private releaseIfHeld(runId: string, node: WatchNode, claim: string, rc: number): void {
    if (rc === HELD_BEFORE_WRITE) {
      this.releaseClaim(runId, claim);
    } else if (rc === 2 && this.runDispatch !== spawnWatchdogDispatch) {
      // An injected CLI may expose only the exit code. Require the same revision still held.
      const current = this.freshState(runId, {}).nodes?.find(n => n.id === node.id);
      if (current && (current.hold || current.temp_hold) && nodeStateKey(current) === nodeStateKey(node)) {
        this.releaseClaim(runId, claim);
      }
    }
  }

  private claim(runId: string, name: string): boolean {
    const dir = join(watchdogDir(this.home), runId, "claims");
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), this.now().toISOString(), { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }

  private releaseClaim(runId: string, name: string): void {
    try {
      unlinkSync(join(watchdogDir(this.home), runId, "claims", name));
    } catch {
      /* already gone */
    }
  }

  /** Runs one node's actions in order; the node is skipped by inspect until they finish. */
  private chain(runId: string, nodeId: string, body: () => Promise<void>): void {
    const key = `${runId}/${nodeId}`;
    this.busy.add(key);
    const p = body()
      .catch((err: unknown) => this.log(`${key} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.busy.delete(key);
        this.inflight.delete(p);
      });
    this.inflight.add(p);
  }

  private async act(runId: string, nodeId: string | null, rule: WatchdogRule, args: string[], detail: string): Promise<number> {
    let rc: number;
    try {
      rc = await this.runDispatch(args, this.home);
    } catch (err) {
      this.log(`${args.join(" ")} failed: ${err instanceof Error ? err.message : String(err)}`);
      rc = -1;
    }
    this.record({ at: this.now().toISOString(), run: runId, node: nodeId, rule, action: args.slice(0, 2).join(" ") + (args[4] !== undefined && args[1] === "update" ? ` ${args[4]}` : ""), detail, rc: rc === HELD_BEFORE_WRITE ? 2 : rc });
    return rc;
  }

  private flag(runId: string, nodeId: string, rule: WatchdogRule, detail: string, status: string): void {
    const at = this.now().toISOString();
    this.flags.set(`${runId}/${nodeId}/${rule}`, { run: runId, node: nodeId, rule, detail, at, status });
    this.persistFlags();
    this.record({ at, run: runId, node: nodeId, rule, action: "flag", detail, rc: null });
  }

  /**
   * Drops a run's flags whose cause is gone: the node left the status the flag was raised in (retried,
   * finished, removed), or an `unverified` node now has its handoff.md.
   */
  private dropStaleFlags(runId: string, nodes: WatchNode[]): void {
    let dropped = false;
    for (const [key, f] of this.flags) {
      if (f.run !== runId) {
        continue;
      }
      const node = nodes.find((n) => n.id === f.node);
      if (flagCleared(f, node === undefined ? undefined : { status: node.status ?? "" }, node !== undefined && handoffPresent(this.home, runId, node))) {
        this.flags.delete(key);
        dropped = true;
      }
    }
    if (dropped) {
      this.persistFlags();
    }
  }

  /** The flags the CLI and API read (`<home>/watchdog/flags.json`), written on every change. */
  private persistFlags(): void {
    try {
      writeFlags(this.home, [...this.flags.values()]);
    } catch (err) {
      this.log(`flags.json write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private forgetDead(runId: string): void {
    for (const key of this.deadSince.keys()) {
      if (key.startsWith(`${runId}/`)) {
        this.deadSince.delete(key);
      }
    }
  }

  private record(action: WatchdogAction): void {
    this.remember(action);
    this.log(`${action.rule} ${action.run}${action.node === null ? "" : ` ${action.node}`}: ${action.action} (${action.detail})${action.rc === null ? "" : ` rc=${action.rc}`}`);
    try {
      mkdirSync(watchdogDir(this.home), { recursive: true });
      appendFileSync(actionsLog(this.home), `${JSON.stringify(action)}\n`);
    } catch (err) {
      this.log(`actions.log write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private remember(action: WatchdogAction): void {
    this.actions.push(action);
    if (this.actions.length > LAST_ACTIONS) {
      this.actions.splice(0, this.actions.length - LAST_ACTIONS);
    }
    const counters = this.counters.get(action.run) ?? emptyCounters();
    const key = counterFor(action.rule, action.action);
    if (key !== null) {
      counters[key] += 1;
    }
    this.counters.set(action.run, counters);
  }

  /** Counters and last actions survive a restart: they are rebuilt from the log's tail. */
  private loadLog(): void {
    for (const line of tailLines(actionsLog(this.home))) {
      try {
        const a = JSON.parse(line) as WatchdogAction;
        if (typeof a.run === "string" && typeof a.rule === "string" && typeof a.action === "string") {
          this.remember(a);
        }
      } catch {
        // a torn line is skipped
      }
    }
  }

  /**
   * Flags of runs that are no longer running are dropped: nothing is left to watch there. Each running
   * run's flags are re-checked against its state.json on every read, so a cleared cause clears its flag
   * even when no state change reached the engine.
   */
  private liveFlags(): WatchdogFlag[] {
    const running = new Map<string, WatchNode[]>();
    // The run summaries are memoised per run, so this reads state.json only for the running runs.
    for (const summary of listRuns(orchPaths(this.home))) {
      if (summary.status !== "running") {
        continue;
      }
      try {
        const st = JSON.parse(readFileSync(join(this.home, "runs", summary.run_id, "state.json"), "utf8")) as WatchRun;
        running.set(summary.run_id, st.nodes ?? []);
      } catch {
        // a state.json that vanished or tore mid-write is skipped
      }
    }
    for (const [id, nodes] of running) {
      this.dropStaleFlags(id, nodes);
    }
    return [...this.flags.values()].filter((f) => running.has(f.run)).map(({ status: _status, ...f }) => f);
  }

  status(): WatchdogStatus {
    return {
      generated_at: this.now().toISOString(),
      state: this.startedAt === null ? "off" : "on",
      started_at: this.startedAt,
      last_actions: [...this.actions].reverse(),
      runs: Object.fromEntries(this.counters),
      flags: this.liveFlags(),
      ghosts: this.ghostCount(),
    };
  }

  // Ghost runners, from one process scan per 30 s. The scan (`ps`, blocking) runs in a worker, so the
  // route returns the last count at once. Until the first scan ends the count is 0. A failed scan reports 0.
  private ghostCache: { at: number; count: number } | null = null;
  private ghostScanning = false;
  private ghostCount(): number {
    const nowMs = this.now().getTime();
    if (!this.ghostScanning && (this.ghostCache === null || nowMs - this.ghostCache.at >= GHOST_SCAN_MS)) {
      this.startGhostScan(nowMs);
    }
    return this.ghostCache?.count ?? 0;
  }

  private startGhostScan(nowMs: number): void {
    this.ghostScanning = true;
    const worker = new Worker(new URL("./ghost-worker.ts", import.meta.url).href);
    const finish = (count: number): void => {
      this.ghostCache = { at: nowMs, count };
      this.ghostScanning = false;
      worker.terminate();
    };
    worker.onmessage = (event: MessageEvent<unknown>): void => finish(typeof event.data === "number" ? event.data : 0);
    worker.onerror = (): void => finish(0);
    worker.postMessage("scan");
  }
}

const services = new Map<string, WatchdogService>();

/** The one watchdog per state directory; the API reads through it whether or not it was started. */
export function watchdogFor(home: string): WatchdogService {
  let w = services.get(home);
  if (w === undefined) {
    w = new WatchdogService(home);
    services.set(home, w);
  }
  return w;
}

/** Server startup: the watchdog owns the auto-dispatch engine, so it replaces `startRunEngine`. */
export function startWatchdog(home: string): WatchdogService {
  const w = watchdogFor(home);
  w.begin();
  return w;
}
