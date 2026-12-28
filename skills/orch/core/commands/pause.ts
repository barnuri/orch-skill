// `run pause | resume | stop | set | guard` and `node cancel`. Port of lib/runs/pause.sh.
import { nextNodeEpoch, nodeStateKey } from "../../../../src/shared/node-state-key.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { orchHome, paths } from "../state/home.ts";
import { loadRun, type RunState } from "../state/store.ts";
import { descendants, jobStatus, pidAlive, signalTree, sleep } from "../state/proc.ts";
import { closeJobTab } from "../adapters/herdr.ts";
import { capturedFreehandSession, explicitFreehandResume, freehandRetryBlock } from "../adapters/freehand-session.ts";
import { checkRecovery, ev, findNode, OpError, segClose, setStatus } from "../runs/node.ts";
import { mutateRun, mutateRunOnce } from "./node.ts";
import { dispatchNodeJob, nodeLiveJob } from "./dispatch.ts";
import { startInProgress } from "../runs/start-reservation.ts";
import { coordinatorRecord, coordinatorAutoRecord, coordSweep, coordinatorStarter } from "./inbox.ts";
import { healthMonitorAutostart } from "./health.ts";
import { noteManualSwitch, type PauseRun } from "../runs/automation-pause.ts";

const RUN_PAUSE_USAGE = "dispatch.ts run pause <run-id>";
const RUN_RESUME_USAGE = "dispatch.ts run resume <run-id> [--stopped]";
const RUN_STOP_USAGE = "dispatch.ts run stop <run-id>";
const RUN_SET_USAGE = "dispatch.ts run set <run-id> (auto_dispatch true|false|max_parallel N|-1|idle_autopilot true|false|max_fix_nodes N|builder_profile P|verify_profile P|goal_file PATH)";
const COORD_USAGE = "dispatch.ts run set <run-id> orchestrator   (run in the orchestrator pane: HERDR_PANE_ID, HERDR_SOCKET_PATH set)\ndispatch.ts run set <run-id> coordinator   (alias)";
const NODE_CANCEL_USAGE = "dispatch.ts node cancel <run-id> <node-id>";
const STOP_GRACE = () => Number(process.env.RUN_STOP_GRACE ?? 5);
const STOP_START_WAIT = () => Number(process.env.RUN_STOP_START_WAIT ?? 60);

const out = (s: string) => process.stdout.write(s);
const err = (s: string) => process.stderr.write(s);
const note = (ctx: any, text: string) => ev(ctx, "note", "", "", "", text);

async function requireRun(home: string, id: string) {
  const r = await loadRun(home, id);
  if (!r) err(`run ${id}: unknown run\n`);
  return r;
}

// pause_guard: prints "run stopped" or "run paused" and returns 3 when the run is either.
export async function pauseGuard(home: string, run: string, toErr = false): Promise<number> {
  const out = toErr ? err : (x: string) => process.stdout.write(x);
  if (!run) return 0;
  const r = await loadRun(home, run);
  if (r?.stopped === true) return (out(`run stopped: ${run} (dispatch.ts run resume ${run} --stopped)\n`), 3);
  if (r?.paused === true) return (out(`run paused: ${run} (dispatch.ts run resume ${run})\n`), 3);
  return 0;
}

export const runGuard = (args: string[]) => pauseGuard(orchHome(), args[0] ?? "");

export async function runPause(args: string[]): Promise<number> {
  if (args.length !== 1 || !args[0]) return (err(`usage: ${RUN_PAUSE_USAGE}\n`), 2);
  const home = orchHome();
  if (!(await requireRun(home, args[0]))) return 2;
  const rc = await mutateRun(home, args[0], (r, ctx) => {
    r.paused = true;
    r.auto_resume = true;
    r.paused_at = ctx.now;
    note(ctx, "run paused");
  });
  if (rc === 0) out(`paused: ${args[0]}\n`);
  return rc;
}

// orchestrator register <run>: record the calling terminal (herdr pane, else hc terminal) as the run's coordinator.
export async function coordinatorRegister(args: string[]): Promise<number> {
  const [run = ""] = args;
  if (!run) return (err("usage: dispatch.ts orchestrator register <run-id> [--session <opencode-session-id>]\n\ncoordinator register <run-id> is an alias.\n"), 2);
  // --session states the coordinator's session when herdr does not know it: the status line matches on it.
  const si = args.indexOf("--session");
  const session = si !== -1 ? args[si + 1] ?? "" : "";
  if (session) process.env.ORCH_COORD_SESSION = session;
  const home = orchHome();
  if (!(await requireRun(home, run))) return 2;
  const terminal = (!!process.env.HERDR_PANE_ID && !!process.env.HERDR_SOCKET_PATH) || !!process.env.HC_TERMINAL_ID;
  if (!terminal && session) return coordinatorRegisterSession(home, run, session);
  return coordinatorRecord(home, run);
}

// No terminal, only a session id: record the session as the run's orchestrator (harness_session too), so
// the supervisor does not take over while that session is alive. Messages stay in the inbox (no pane to type into).
async function coordinatorRegisterSession(home: string, run: string, session: string): Promise<number> {
  const rc = await mutateRun(home, run, (r, ctx) => {
    r.harness_session = session;
    r.coordinator = { transport: "session", pane_id: "", socket_path: "", workspace_id: "", session_id: session, at: ctx.now, unreachable: null, candidates: null, backlog_pending: false, started_by: coordinatorStarter() };
    note(ctx, `coordinator set: session ${session} (no terminal)`);
  });
  if (rc === 0) out(`coordinator: ${run} session ${session}\n`);
  return rc;
}

export async function runSet(args: string[]): Promise<number> {
  const [run = "", key = "", value = ""] = args;
  if (!run || !key) return (err(`usage: ${RUN_SET_USAGE}\n  or: ${COORD_USAGE}\n`), 2);
  const home = orchHome();
  if ((key === "orchestrator" || key === "coordinator") && args.length === 2) {
    if (!(await requireRun(home, run))) return 2;
    return coordinatorRecord(home, run);
  }
  if (args.length === 3 && ["idle_autopilot", "max_fix_nodes", "builder_profile", "verify_profile", "goal_file"].includes(key)) return runSetAutopilot(home, run, key, value);
  if (args.length !== 3 || !["auto_dispatch", "max_parallel"].includes(key)) return (err(`run set: unknown key ${key}\n  usage: ${RUN_SET_USAGE}\n`), 2);
  if (key === "auto_dispatch" && value !== "true" && value !== "false") return (err("run set: auto_dispatch must be true or false\n"), 2);
  if (key === "max_parallel" && value !== "-1" && (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 30)) return (err("run set: max_parallel must be -1 or an integer 1-30\n"), 2);
  if (!(await requireRun(home, run))) return 2;
  const rc = await mutateRun(home, run, (r, ctx) => {
    if (key === "auto_dispatch") { r.auto_dispatch = value === "true"; noteManualSwitch(r as unknown as PauseRun, "auto_dispatch"); }
    else r.max_parallel = Number(value);
    note(ctx, `${key} ${value}`);
  });
  if (rc === 0) out(`${key}: ${run} ${value}\n`);
  return rc;
}

// Idle autopilot settings (commands/idle-autopilot.ts). An empty profile or goal_file value clears the key.
async function runSetAutopilot(home: string, run: string, key: string, value: string): Promise<number> {
  if (key === "idle_autopilot" && value !== "true" && value !== "false") return (err("run set: idle_autopilot must be true or false\n"), 2);
  if (key === "max_fix_nodes" && (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 30)) return (err("run set: max_fix_nodes must be an integer 1-30\n"), 2);
  if (!(await requireRun(home, run))) return 2;
  const rc = await mutateRun(home, run, (r, ctx) => {
    if (key === "idle_autopilot") { r.idle_autopilot = value === "true"; noteManualSwitch(r as unknown as PauseRun, "idle_autopilot"); }
    else if (key === "max_fix_nodes") r.max_fix_nodes = Number(value);
    else if (value === "") delete r[key];
    else r[key] = value;
    note(ctx, `${key} ${value}`);
  });
  if (rc === 0) out(`${key}: ${run} ${value}\n`);
  return rc;
}

function jobPid(home: string, job: string): number {
  try {
    return Number(readFileSync(join(paths.jobs(home), job, "pid"), "utf8").replace(/\s/g, "")) || 0;
  } catch {
    return 0;
  }
}

// SIGTERM to the job's process group, a check for the grace period, then SIGKILL. True when it was alive.
export async function stopKillJob(home: string, job: string): Promise<boolean> {
  const pid = job ? jobPid(home, job) : 0;
  if (!pid || !pidAlive(pid)) return false;
  // The tree is read once: after the wrapper dies its children are re-parented and no longer found from it.
  const tree = descendants(pid);
  const alive = () => pidAlive(pid) || tree.some((p) => pidAlive(p));
  signalTree(pid, "SIGTERM", tree);
  for (let i = 0; alive() && i < STOP_GRACE() * 10; i++) await sleep(100);
  let code = 143;
  if (alive()) { signalTree(pid, "SIGKILL", tree); code = 137; }
  // A job killed before its wrapper installed the signal handler leaves no exit code: record the one the signal gives.
  const ec = join(paths.jobs(home), job, "exit_code");
  if (!existsSync(ec)) { try { writeFileSync(ec, `${code}\n`); } catch { /* job dir gone */ } }
  await closeJobTab(home, join(paths.jobs(home), job));
  return true;
}

// A start reserved before the stop still spawns its job, so wait for it to be recorded (and for a Herdr job to
// write its pid) before looking for jobs to kill.
async function settleStarts(home: string, run: string): Promise<{ state: RunState; pending: string[] }> {
  const deadline = Date.now() + STOP_START_WAIT() * 1000;
  for (;;) {
    const state = (await loadRun(home, run))!;
    const pending = state.nodes.filter((n) => startInProgress(n) || pidPending(home, n)).map((n) => String(n.id));
    if (pending.length === 0 || Date.now() >= deadline) return { state, pending };
    await sleep(100);
  }
}

function pidPending(home: string, node: any): boolean {
  const job = node.status === "running" ? String(node.job_id ?? "") : "";
  return !!job && !jobPid(home, job) && jobStatus(paths.jobs(home), job) === "running";
}

export async function runStop(args: string[]): Promise<number> {
  if (args.length !== 1 || !args[0]) return (err(`usage: ${RUN_STOP_USAGE}\n`), 2);
  const [run] = args;
  const home = orchHome();
  if (!(await requireRun(home, run))) return 2;
  let rc = await mutateRun(home, run, (r, ctx) => {
    r.stopped = true;
    r.auto_resume = false;
    r.stopped_at = ctx.now;
  });
  if (rc !== 0) return 1;
  const { state, pending } = await settleStarts(home, run);
  let killed = 0;
  const unrecorded = new Set<string>();
  for (const n of state.nodes) {
    if (n.status === "running") {
      if (n.job_id && (await stopKillJob(home, String(n.job_id)))) killed++;
    } else if (n.status === "waiting" && n.start_reservation) {
      // The dispatcher died between the spawn and the record.
      const job = await nodeLiveJob(home, run, String(n.id));
      if (job && (await stopKillJob(home, job))) {
        killed++;
        unrecorded.add(String(n.id));
      }
    }
  }
  rc = await mutateRun(home, run, (r, ctx) => {
    for (const n of r.nodes) {
      if (n.status !== "running" && !unrecorded.has(String(n.id))) continue;
      segClose(n, ctx.now);
      n.finished_at = ctx.now;
      n.state_epoch = nextNodeEpoch(n);
      n.status = "stopped";
      n.stopped_at = ctx.now;
      n.next_retry_at = null;
    }
    note(ctx, "run stopped");
  });
  if (rc !== 0) return 1;
  out(`stopped: ${run} (killed ${killed} job(s))\n`);
  if (pending.length === 0) return 0;
  err(`run stop: ${pending.join(", ")} still starting; run \`dispatch.ts run stop ${run}\` again to kill the job\n`);
  return 1;
}

async function redispatch(home: string, run: string, node: any): Promise<boolean> {
  const id = node.id;
  const prompt = String(node.prompt ?? "");
  if (!prompt) return (err(`resume: ${id} has no recorded prompt, left as running\n`), false);
  const target = node.profile ? ["--profile", String(node.profile)] : node.adapter ? [String(node.adapter)] : [];
  if (target.length === 0) return (err(`resume: ${id} has no profile or adapter, left as running\n`), false);
  const extra = ((node.dispatch_args ?? []) as string[]).filter((a) => a !== "");
  let resume = String(node.session ?? "");
  let message = prompt;
  if (node.adapter === "freehand") {
    const exit = node.job_id && join(paths.jobs(home), String(node.job_id), "exit_code");
    if (exit && existsSync(exit) && (await Bun.file(exit).text()).trim() === "0") {
      out(`resume: ${id} already finished. Run sync will collect its result.\n`);
      return true;
    }
    const block = await freehandRetryBlock(home, node.job_id);
    if (block) return (err(`resume: ${id} requires manual correction (${block}).\n`), false);
    resume = process.env.ORCH_RESUME_SESSION || await capturedFreehandSession(home, node);
    if (!resume && !explicitFreehandResume(extra)) {
      err(`resume: ${id} has no captured FreeHand session. Skipping automatic replay.\n`);
      return false;
    }
    message = "Continue the interrupted task from where you left off. Check the existing work before making changes.";
  }
  let expectedState = "";
  const rc0 = await mutateRunOnce(home, run, (r) => {
    const current = findNode(r, id);
    if (!current) throw new OpError(`resume: missing node ${id}`);
    checkRecovery(r, current, nodeStateKey(node));
    current.state_epoch = nextNodeEpoch(current);
    current.status = "waiting";
    expectedState = nodeStateKey(current);
  });
  if (rc0 !== 0) return false;
  const res = await dispatchNodeJob(home, run, id, [...target, message, ...extra], { resume, expectedState, automatic: true });
  if (res.rc !== 0) return false;
  if (message !== prompt) {
    await mutateRun(home, run, (r) => {
      const current = findNode(r, id);
      if (current && current.job_id === res.jobId) { current.prompt = prompt; }
    });
  }
  out(`redispatched: ${id} ${res.jobId}\n`);
  return true;
}

export async function runResume(args: string[]): Promise<number> {
  const run = args[0] ?? "";
  if (!run) return (err(`usage: ${RUN_RESUME_USAGE}\n`), 2);
  const rest = args.slice(1);
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--stopped")) return (err(`usage: ${RUN_RESUME_USAGE}\n`), 2);
  const force = rest.length === 1;
  const home = orchHome();
  const st = await requireRun(home, run);
  if (!st) return 2;
  if (st.stopped === true && !force) {
    err(`run resume: ${run} was stopped by a user; resume it with --stopped (the run page Resume button)\n`);
    return 3;
  }
  const rc = await mutateRun(home, run, (r, ctx) => {
    const from = r.paused_at ?? r.stopped_at;
    if (from != null && from < ctx.now) r.pauses = [...(r.pauses ?? []), { from, to: ctx.now }];
    r.paused = false;
    r.auto_resume = false;
    r.paused_at = null;
    r.stopped = false;
    r.stopped_at = null;
    // A limit still reached pauses the run again at the next check: limits resume raises or ignores it.
    if (r.limit_hit != null || (r.limit_hits ?? []).length) {
      r.limit_hit = null;
      r.limit_hits = [];
    }
    note(ctx, "run resumed");
  });
  if (rc !== 0) return 1;
  out(`resumed: ${run}\n`);
  let code = 0;
  for (const n of st.nodes.filter((x) => x.status === "running" || (force && x.status === "stopped"))) {
    // Plain `run resume` (boot-resume, limits resume) only recovers interrupted running jobs; a stopped node stays stopped unless --stopped.
    const pid = n.job_id ? jobPid(home, String(n.job_id)) : 0;
    if (pid && pidAlive(pid)) {
      out(`alive: ${n.id} ${n.job_id}\n`);
      continue;
    }
    // A node over its own spend limit is not started again (limits resume --raise or --ignore clears the mark).
    if (n.limit_reached) {
      out(`limit reached: ${n.id} not redispatched\n`);
      continue;
    }
    if (!(await redispatch(home, run, n))) code = 1;
  }
  return code;
}

export async function nodeCancel(args: string[]): Promise<number> {
  const [run = "", node = ""] = args;
  if (!run || !node || args.length !== 2) return (err(`usage: ${NODE_CANCEL_USAGE}\n`), 2);
  const home = orchHome();
  const st = await requireRun(home, run);
  if (!st) return 2;
  const n = findNode(st, node);
  if (!n) return (err(`node ${node}: not in this run\n`), 2);
  if (n.status !== "running") return (err(`node cancel: ${node} is ${n.status}, not running\n`), 3);
  const killed = n.job_id ? await stopKillJob(home, String(n.job_id)) : false;
  const rc = await mutateRun(home, run, (r, ctx) => setStatus(r, node, "stopped", "", "", "", "", ctx));
  if (rc !== 0) return 1;
  out(killed ? `cancelled: ${node} (job killed)\n` : `cancelled: ${node} (no live job)\n`);
  return 0;
}

// Hidden helpers for the bash that still calls the old lib functions (run create hooks, run sync guard, wait loop).
export async function runUtil(args: string[]): Promise<number> {
  const [verb = "", run = ""] = args;
  const home = orchHome();
  const r = run ? await loadRun(home, run) : null;
  switch (verb) {
    case "guard": return pauseGuard(home, run);
    case "paused": return r?.paused === true ? 0 : 1;
    case "stopped": return r?.stopped === true ? 0 : 1;
    case "auto-record": await coordinatorAutoRecord(home, run); return 0;
    case "monitor-autostart": await healthMonitorAutostart(home, run); return 0;
    case "sweep": for (const l of await coordSweep(home, run)) process.stdout.write(l + "\n"); return 0;
    default: return (err("usage: run-util guard|paused|stopped|auto-record|monitor-autostart|sweep <run-id>\n"), 2);
  }
}
