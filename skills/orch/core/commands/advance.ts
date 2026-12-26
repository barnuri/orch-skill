// `run advance`: one scheduler step (sync, apply a finished plan, dispatch ready nodes), optionally looped.
// Ported from lib/runs/plan.sh (run_advance_once, cmd_run_advance). `run sync` still runs through dispatch.ts
// runs in-process (stdout muted, pause answered by run sync itself as in bash).
import { nodeStateKey } from "../../../../src/shared/node-state-key.ts";
import { join } from "node:path";
import { orchHome, paths } from "../state/home.ts";
import { loadRun } from "../state/store.ts";
import { loadHold, waitForLoad } from "../state/load.ts";
import { loadProfilesDoc, maxParallelCapFrom, runCapFrom } from "../state/settings.ts";
import { findNode, ID_PATTERN, OpError } from "../runs/node.ts";
import { BUILTIN_DEFAULTS, profileCapFromConfig } from "../../../../src/shared/profile-effective.ts";
import { existsSync } from "node:fs";
import { schedulerStates, settledFor, type ProjectionNodeInput } from "../runs/projection.ts";
import { dispatchNodeJob, runFinish, withNodeLock } from "./dispatch.ts";
import { planApply } from "./plan.ts";
import { errLine, resolveRun } from "./node.ts";
import { runSync as runSyncCmd } from "./runs.ts";
import { hitText } from "../limits.ts";

export const RUN_ADVANCE_USAGE = "dispatch.ts run advance <run-id> [--until-done] [--interval SECS] [--timeout SECS] [--no-finish] [--stop-on blocked|error|timeout|all]";
const ADVANCE_INTERVAL_DEFAULT = 15;

const out = (s: string) => void process.stdout.write(s);
const err = (s: string) => void process.stderr.write(s);

async function syncQuiet(runId: string): Promise<boolean> {
  const w = process.stdout.write;
  (process.stdout as any).write = () => true;
  try {
    return (await runSyncCmd([runId])) === 0;
  } finally {
    (process.stdout as any).write = w;
  }
}

const count = (run: any, ...st: string[]) => (run.nodes ?? []).filter((n: any) => st.includes(n.status)).length;

async function hasNewJob(home: string, runId: string, nodeId: string, previousJob: unknown, job: unknown): Promise<boolean> {
  if (typeof job !== "string" || job === previousJob || !ID_PATTERN.test(job)) { return false; }
  const dir = join(paths.jobs(home), job);
  const binding = await Bun.file(join(dir, "node")).text().catch(() => "");
  return binding.trim() === `${runId}/${nodeId}` && !existsSync(join(dir, "exit_code"));
}

async function dispatchReady(home: string, runId: string, nodeId: string, previousJob: unknown, prompt: string, expectedState: string): Promise<"started" | "concurrent" | "failed"> {
  // As in dispatchNodeJob, wait for load before taking the node lock.
  const gated = process.env.ORCH_LOAD_GATE === "1";
  const held = gated ? await waitForLoad(home) : await loadHold(home);
  if (held && gated) {
    errLine(`node dispatch: ${nodeId} held: ${held}`);
    return "failed";
  }
  if (held) { errLine(`warning: ${held}: starting ${nodeId} anyway (manual dispatch)`); }
  try {
    return await withNodeLock(home, runId, nodeId, async () => {
      const run = await loadRun(home, runId);
      const node = run ? findNode(run, nodeId) : undefined;
      // Check before dispatch: a real spawn failure can return the same code as a lost race.
      if (node?.status === "running" && await hasNewJob(home, runId, nodeId, previousJob, node.job_id)) {
        return "concurrent";
      }
      const target = node?.profile ? ["--profile", node.profile] : node?.adapter ? [node.adapter] : [];
      const extra = ((node?.dispatch_args ?? []) as string[]).filter(arg => arg !== "");
      const result = await dispatchNodeJob(home, runId, nodeId, [...target, prompt, ...extra], { locked: true, automatic: true, expectedState });
      return result.rc === 0 ? "started" : "failed";
    });
  } catch (error) {
    if (!(error instanceof OpError)) { throw error; }
    errLine(error.message);
    return "failed";
  }
}

export async function advanceOnce(home: string, runId: string): Promise<number> {
  if (!(await syncQuiet(runId))) return 1;
  // Requirements move along every pass: finished work -> implemented -> independent verifier -> done, or gap nodes.
  try {
    const { advanceRequirements } = await import("./req-flow.ts");
    await advanceRequirements(home, runId);
  } catch {
    // A failed requirement step never stops the scheduler; the next pass retries it.
  }
  let run = (await loadRun(home, runId))!;
  const planNode = run.plan?.node ?? "";
  if (planNode !== "" && !run.plan?.applied) {
    const st = findNode(run, planNode)?.status;
    if (st === "done") {
      if ((await planApply([runId])) !== 0) return 1;
    } else if (st === "error") {
      err(`advance: planner node ${planNode} failed — see orch node digest ${runId} ${planNode}\n`);
      return 1;
    }
    run = (await loadRun(home, runId))!;
  }
  const doc = await loadProfilesDoc(home);
  // A paused run (by hand or by a limit that run sync just reported) starts no node.
  if (run.paused === true || run.stopped === true) {
    const hit = run.limit_hit ? `: limit reached: ${hitText(run.limit_hit)}` : "";
    out(`paused: ${runId}${hit} (dispatch.ts ${run.limit_hit ? `limits resume ${runId} --raise <value>|--ignore` : `run resume ${runId}`})\n`);
    return 3;
  }
  const slots = runCapFrom(maxParallelCapFrom(doc), run.max_parallel) - count(run, "running");
  const dispatched: string[] = [];
  const concurrent: string[] = [];
  const queued: string[] = [];
  const manual: string[] = [];
  const loadHeld = await loadHold(home);
  const held: string[] = [];
  const withFiles = await Promise.all(run.nodes.map(async (n: any) => ({ ...n, has_prompt_file: await Bun.file(join(home, "runs", runId, "prompts", `${n.id}.md`)).exists() })));
  const states = schedulerStates({ nodes: withFiles as ProjectionNodeInput[], edges: run.edges ?? [] }, slots, Boolean(loadHeld), { defaultProfile: String((run as any).default_profile ?? (run as any).profile ?? ""), profileCap: profileCapFromConfig(doc as any, BUILTIN_DEFAULTS.max_parallel ?? 30), settled: settledFor(run.nodes as any, (id) => existsSync(join(home, "runs", runId, "out", id, "handoff.md"))) });
  for (const n of run.nodes) {
    const st = states.get(n.id)!.state;
    if (st === "needs-prompt") manual.push(n.id);
    else if (st === "queued") queued.push(n.id);
    else if (st === "held" && loadHeld && !(n.hold || n.needs_user)) held.push(n.id);
    else if (st === "ready") {
      const pf = join(home, "runs", runId, "prompts", `${n.id}.md`);
      const prompt = (await Bun.file(pf).exists()) ? `@${pf}` : String(n.prompt ?? "");
      const outcome = await dispatchReady(home, runId, n.id, n.job_id, prompt, nodeStateKey(n));
      if (outcome === "failed") { return 1; }
      if (outcome === "concurrent") { concurrent.push(n.id); continue; }
      dispatched.push(n.id);
    }
  }
  run = (await loadRun(home, runId))!;
  out(`dispatched: ${dispatched.join(",")}\nqueued: ${queued.join(",")}\n`);
  if (concurrent.length) { out(`already running: ${concurrent.join(",")}\n`); }
  if (held.length) out(`held: ${loadHeld}: ${held.join(",")}\n`);
  if (manual.length) out(`needs-prompt: ${manual.join(",")}\n`);
  out(`running: ${count(run, "running")}  waiting: ${count(run, "waiting")}  done: ${count(run, "done", "skipped")}  error: ${count(run, "error")}\n`);
  if (dispatched.length === 0 && concurrent.length === 0 && count(run, "running") === 0 && count(run, "waiting") > 0) {
    out(`blocked: ${run.nodes.filter((n) => n.status === "waiting").map((n) => n.id).join(",")}\n`);
    return 3;
  }
  return 0;
}

export async function runAdvance(args: string[]): Promise<number> {
  const runArg = args[0] ?? "";
  if (runArg === "") return (err(`usage: ${RUN_ADVANCE_USAGE}\n`), 2);
  let untilDone = false;
  let interval = String(ADVANCE_INTERVAL_DEFAULT);
  let timeout = "0";
  let finish = true;
  let stopOn = "all";
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--until-done") untilDone = true;
    else if (a === "--interval") interval = args[++i] ?? "";
    else if (a === "--timeout") timeout = args[++i] ?? "";
    else if (a === "--no-finish") finish = false;
    else if (a === "--stop-on") stopOn = args[++i] ?? "";
    else return (err(`run advance: unknown argument ${a}\n  usage: ${RUN_ADVANCE_USAGE}\n`), 2);
  }
  if (!/^[0-9]+$/.test(interval) || Number(interval) < 1 || !/^[0-9]+$/.test(timeout)) {
    return (err("run advance: --interval expects >= 1 and --timeout >= 0 seconds\n"), 2);
  }
  if (!["blocked", "error", "timeout", "all"].includes(stopOn)) {
    return (err("run advance: --stop-on must be blocked, error, timeout, or all\n"), 2);
  }
  const home = orchHome();
  const runId = await resolveRun(home, runArg);
  if (runId === null) return 1;
  let elapsed = 0;
  for (;;) {
    const rc = await advanceOnce(home, runId);
    if (rc === 1) return 1;
    const run = (await loadRun(home, runId))!;
    if (count(run, "waiting", "running") === 0 && run.nodes.length > 0) {
      if (finish && run.status === "running") {
        let last = "";
        let frc = 0;
        const w = process.stdout.write.bind(process.stdout);
        (process.stdout as any).write = (s: string) => ((last = String(s).trim().split("\n").pop() ?? last), true);
        try {
          frc = await runFinish([runId]);
        } finally {
          (process.stdout as any).write = w;
        }
        if (frc === 0) out(`finished: ${last}\n`);
        else err(`advance: run not finished, fix the failures above (run verify ${runId})\n`);
        return frc === 0 ? 0 : 1;
      }
      return 0;
    }
    // --stop-on: blocked stops when nothing can move (exit 3), error stops at the first errored node (exit 3,
    // before an auto retry), timeout only at --timeout (exit 124), all at blocked or timeout (an errored node
    // that is not retried blocks the run, so all still stops on it). --timeout applies also while blocked.
    const errored = run.nodes.filter((n) => n.status === "error").map((n) => n.id);
    if (errored.length > 0 && stopOn === "error") {
      err(`advance: stopped on error: ${errored.join(",")}\n`);
      return 3;
    }
    if (rc === 3 && (stopOn === "blocked" || stopOn === "all")) return 3;
    if (!untilDone) return 0;
    if (Number(timeout) > 0 && elapsed >= Number(timeout)) {
      err(`advance: timed out after ${timeout}s (run still active)\n`);
      return 124;
    }
    await Bun.sleep(Number(interval) * 1000);
    elapsed += Number(interval);
  }
}
