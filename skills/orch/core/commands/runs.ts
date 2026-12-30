// Run lifecycle commands: `run start|list|retry|sync`, `__run-cancel`, `prune`. Ported from lib/runs/runs.sh
// (cmd_run_start, cmd_run_list, cmd_run_retry, cmd_run_sync + auto retry, run_cancel, cmd_prune, auto_prune).
import { nodeStateKey } from "../../../../src/shared/node-state-key.ts";
import { nodeProgress } from "../../../../src/shared/node-progress.ts";
import { profileAllowedFor, usageRefusal } from "../../../../src/shared/profile-usage.ts";
import { mkdir, readdir, stat } from "node:fs/promises";
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { orchHome, paths } from "../state/home.ts";
import { epochOf, nowIso } from "../state/clock.ts";
import { loadRun, type RunState } from "../state/store.ts";
import { acquireLock } from "../state/lock.ts";
import { jobStatus, pidAlive, signalTree } from "../state/proc.ts";
import { activityRows, staleMinutes, staleNodes } from "../state/timing.ts";
import { loadProfilesDoc, runCap, settingFrom } from "../state/settings.ts";
import { trashPath } from "../state/trash.ts";
import { ev, findNode, setStatus, doneVerify, nextRetryAt, ID_PATTERN, handoffProblem, VERDICTS } from "../runs/node.ts";
import { attemptCount } from "../../../../src/shared/attempt-count.ts";
import { isEngineNode } from "../../../../src/shared/engine-node.ts";
import { closeJobTab, hcJobTail, jobGoneNote } from "../adapters/herdr.ts";
import { hubNodeSettle } from "../adapters/hub.ts";
import { capturedFreehandSession, explicitFreehandResume, freehandRetryBlock } from "../adapters/freehand-session.ts";
import { effectiveHarness, freeOnly, profileEligible, profileIsFree } from "../adapters/routing.ts";
import { quotaGroup } from "../limits.ts";
import { failureText, limitedUntil, limitFailure } from "../runs/limit-failure.ts";
import { errLine, mutateRun, mutateRunOnce, resolveRun } from "./node.ts";
import { nodeReady } from "./run.ts";
import { ensureHome } from "./serve.ts";
import { gitToplevel } from "../runs/repo.ts";
import { retryDispatch, profileRequire, nodeLiveJob, EARLY_END_ERROR } from "./dispatch.ts";
import { attemptsAllow, freehandAutoBlock, maxAttemptsOf, retryDue } from "../runs/retry-eligibility.ts";
import { ownerReportLines, ownersVerifyRun } from "./owners.ts";
import { loopCommands } from "./loops.ts";
import { captured } from "../io.ts";
import { addFeedback, readFeedback } from "../feedback.ts";
import { syncStuckAfterResult } from "./reap.ts";
import { archiveFinishedRuns, isArchived } from "../runs/archive.ts";
import { breakerRefusal, loadRunEvents } from "../runs/profile-breaker.ts";

const RUN_STATUSES = ["done", "error", "cancelled"];
const RUN_START_USAGE = 'dispatch.ts run start "<title>" [--id <run-id>] [--description "<text>"] [--limit <key>=<value>]... [--sandbox]';
const RUN_SYNC_USAGE = "dispatch.ts run sync <run-id> [--no-retry]";
const RUN_STOP_USAGE = "dispatch.ts run stop <run-id>";
const RUN_RETRY_USAGE = "dispatch.ts run retry <run-id> [--profile P] [--no-dispatch]";
const PRUNE_USAGE = "dispatch.ts prune [--older-than <N>d|<N>h|<N>] [--dry-run]";
const LOG_TAIL_LINES = 20;
const RETENTION_DEFAULT_DAYS = 7;
const COMMIT_END_EXIT_CODES = new Set(["1", "129"]);

function jobFile(jobDir: string, name: string): string {
  try {
    return readFileSync(join(jobDir, name), "utf8").trim();
  } catch {
    return "";
  }
}

// A handoff the job wrote to <repo>/agent-spec/<slug>/handoff.md instead of $ORCH_NODE_OUT, when that file is newer than the attempt start.
function specHandoffSince(jobDir: string, attemptStartMs: number): string | null {
  const repo = jobFile(jobDir, "repo");
  if (!repo || !Number.isFinite(attemptStartMs)) {
    return null;
  }
  let newest: { file: string; mtime: number } | null = null;
  for (const rel of new Bun.Glob("agent-spec/*/handoff.md").scanSync({ cwd: repo })) {
    const file = join(repo, rel);
    const st = statSync(file);
    if (st.size === 0 || st.mtimeMs < attemptStartMs) continue;
    if (!newest || st.mtimeMs > newest.mtime) newest = { file, mtime: st.mtimeMs };
  }
  return newest?.file ?? null;
}

function literalNodeOutHandoffSince(jobDir: string, attemptStartMs: number): string | null {
  const repo = jobFile(jobDir, "repo");
  if (!repo || !Number.isFinite(attemptStartMs)) return null;
  for (const name of ["$ORCH_NODE_OUT", "${ORCH_NODE_OUT}"]) {
    const file = join(repo, name, "handoff.md");
    const st = statSync(file, { throwIfNoEntry: false });
    if (st && st.size > 0 && st.mtimeMs >= attemptStartMs) {
      return file;
    }
  }
  return null;
}

function recordMissingHandoffFeedback(home: string, runId: string, nodeId: string): void {
  const signature = `missing-handoff:${runId}:${nodeId}`;
  const existing = readFeedback(home).some((item) => item.text.includes(signature) && item.status !== "wontfix");
  if (existing) return;
  addFeedback(home, {
    text: `Automatic orch repair: agent exited successfully without handoff.md (${signature}). Strengthen the shared node rules and prompt wrapper so every node writes handoff.md and records a result before exit.`,
    source: "cli",
    kind: "bug",
    run_id: runId,
    node_id: nodeId,
  }, nowIso());
}

function transcriptHandoff(jobDir: string): string {
  const log = join(jobDir, "log.plain");
  const fallback = join(jobDir, "log");
  let text = "";
  try {
    text = readFileSync(existsSync(log) ? log : fallback, "utf8");
  } catch {
    return "";
  }
  const clean = text.replace(/\r/g, "").trim();
  if (clean.length === 0) return "";
  const lines = clean.split("\n");
  const bounded = lines.slice(-120).join("\n");
  return `# Generated handoff from job output\n\nThe agent exited successfully without writing handoff.md. This handoff was generated from the final job transcript. Review it before accepting the node result.\n\n\x60\x60\x60text\n${bounded}\n\x60\x60\x60\n`;
}

function commitLogHandoff(jobDir: string): string {
  const repo = jobFile(jobDir, "repo");
  const startCommit = jobFile(jobDir, "start_commit");
  if (repo === "" || startCommit === "") return "";
  const head = Bun.spawnSync(["git", "-C", repo, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "ignore" });
  if (head.exitCode !== 0) return "";
  const headCommit = head.stdout.toString().trim();
  if (headCommit === "" || headCommit === startCommit) return "";
  const log = Bun.spawnSync(["git", "-C", repo, "log", "--format=%h %s", `${startCommit}..${headCommit}`], { stdout: "pipe", stderr: "ignore" });
  if (log.exitCode !== 0) return "";
  const commits = log.stdout.toString().trim();
  return commits === "" ? "" : `# Handoff from commit log\n\nThe job ended but left no handoff. These commits were added during the job:\n\n${commits}\n`;
}

const alt = (v: any, d: any) => (v === null || v === undefined || v === false ? d : v);
const out = (s: string) => void process.stdout.write(s);
const readTrim = (f: string): string => {
  try {
    return readFileSync(f, "utf8").trim();
  } catch {
    return "";
  }
};

async function runIds(home: string): Promise<string[]> {
  const names = await readdir(paths.runs(home)).catch(() => [] as string[]);
  return names.filter((n) => existsSync(paths.runState(home, n))).sort();
}

// ---- run start ---------------------------------------------------------------------------------------

export async function runStart(args: string[]): Promise<number> {
  const title = args[0] ?? "";
  if (!title) return (errLine(`usage: ${RUN_START_USAGE}`), 2);
  let runId = "";
  let description = "";
  const limits: Record<string, any> = {};
  let sandbox = false;
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--id") runId = rest[++i] ?? "";
    else if (rest[i] === "--description") description = rest[++i] ?? "";
    else if (rest[i] === "--sandbox") sandbox = true;
    else if (rest[i] === "--limit") {
      // --limit run_usd=5 | node_usd=1 | session_usd=10 | profile_pct.<profile>=85 (off = turn a setting off for this run)
      const m = /^(node_usd|run_usd|session_usd|profile_pct\.[A-Za-z0-9][A-Za-z0-9._-]*)=(.*)$/.exec(rest[++i] ?? "");
      const v = m ? (await import("../limits.ts")).parseLimitValue(m[2]!) : undefined;
      if (!m || v === undefined) return (errLine("run start: --limit expects <node_usd|run_usd|session_usd|profile_pct.<profile>>=<number|off>"), 2);
      if (m[1]!.startsWith("profile_pct.")) limits.profile_pct = { ...(limits.profile_pct ?? {}), [m[1]!.slice(12)]: v };
      else limits[m[1]!] = v;
    } else return (errLine(`run start: unknown argument ${rest[i]}`), 2);
  }
  const home = orchHome();
  if (!(await ensureHome(home))) return 1;
  if (!runId) {
    const d = new Date();
    const stamp = d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");
    runId = `${stamp}-${Math.floor(Math.random() * 65536).toString(16).padStart(4, "0")}`;
  }
  if (!ID_PATTERN.test(runId)) return (errLine(`run start: id must match ^[A-Za-z0-9][A-Za-z0-9._-]*$`), 2);
  const dir = join(paths.runs(home), runId);
  if (existsSync(dir)) return (errLine(`run start: ${runId} already exists`), 2);
  await mkdir(dir, { recursive: true });
  const session = process.env.CLAUDE_CODE_SESSION_ID || process.env.OPENCODE_SESSION_ID || `pid-${process.ppid}`;
  const repo = gitToplevel(process.cwd());
  await Bun.write(
    join(dir, "state.json"),
    JSON.stringify({ run_id: runId, title, ...(repo ? { repo } : {}), ...(description ? { description } : {}), ...(sandbox ? { sandbox: true } : {}), ...(Object.keys(limits).length ? { limits } : {}), harness_session: session, ...(process.env.ORCH_MUTED === "1" ? { muted: true } : {}), started: nowIso(), finished: null, status: "running", nodes: [], edges: [] }, null, 2) + "\n",
  );
  await autoPrune(home);
  if (repo) {
    const rules = await (await import("./retro.ts")).retroLessonsFor(home, repo).catch(() => [] as string[]);
    if (rules.length) errLine(`retro rules from earlier runs on this repo:\n${rules.map((r) => `  - ${r}`).join("\n")}`);
  }
  out(runId + "\n");
  return 0;
}

// ---- run list ----------------------------------------------------------------------------------------

export async function runList(_args: string[]): Promise<number> {
  const home = orchHome();
  const runs: RunState[] = [];
  for (const id of await runIds(home)) {
    const r = await loadRun(home, id);
    if (r) runs.push(r);
  }
  runs.sort((a, b) => String(a.started ?? "").localeCompare(String(b.started ?? "")));
  runs.reverse();
  for (const r of runs) {
    const progress = nodeProgress(r.nodes);
    out([r.run_id, r.status, r.title, `${progress.handled}/${progress.total}`].map((v) => String(v ?? "null")).join("\t") + "\n");
  }
  return 0;
}

// ---- run cancel --------------------------------------------------------------------------------------

export async function runCancel(args: string[]): Promise<number> {
  const runId = args[0] ?? "";
  if (!runId || args.length !== 1) return (errLine(`usage: ${RUN_STOP_USAGE}`), 2);
  const home = orchHome();
  const run = await loadRun(home, runId);
  if (!run) return (errLine(`run ${runId}: unknown run`), 2);
  let stopped = 0;
  for (const n of run.nodes) {
    if (n.status !== "running" || !n.job_id) continue;
    const jobDir = join(paths.jobs(home), String(n.job_id));
    const pid = Number(readTrim(join(jobDir, "pid")));
    if (!pid || !pidAlive(pid)) continue;
    if (signalTree(pid, "SIGTERM").length === 0) continue;
    stopped++;
    await closeJobTab(home, jobDir).catch(() => undefined);
  }
  const rc = await mutateRun(home, runId, (r, ctx) => {
    for (const n of r.nodes) {
      if (n.status === "running") Object.assign(n, { status: "error", error: "cancelled", finished: ctx.now, next_retry_at: null });
      else if (n.status === "waiting") Object.assign(n, { status: "skipped", finished: ctx.now, next_retry_at: null });
    }
    if (r.status !== "covered") r.status = "cancelled";
    r.finished = ctx.now;
    ev(ctx, "run", "", "", "cancelled", "");
  });
  if (rc !== 0) return rc;
  out(`cancelled (stopped ${stopped} job(s))\n`);
  return 0;
}

// ---- run retry ---------------------------------------------------------------------------------------

export async function runRetry(args: string[]): Promise<number> {
  const [runArg = ""] = args;
  if (!runArg) return (errLine(`usage: ${RUN_RETRY_USAGE}`), 2);
  let override = "";
  let noDispatch = false;
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--profile") override = rest[++i] ?? "";
    else if (rest[i] === "--no-dispatch") noDispatch = true;
    else return (errLine(`run retry: unknown argument ${rest[i]}\n  usage: ${RUN_RETRY_USAGE}`), 2);
  }
  const home = orchHome();
  const runId = await resolveRun(home, runArg);
  if (runId === null) return 1;
  const run = await loadRun(home, runId);
  if (!run) return (errLine(`run ${runId}: unknown run`), 2);
  if (override && !(await profileRequire(home, override))) return 2;
  let slots = (await runCap(home, run.max_parallel)) - run.nodes.filter((n) => n.status === "running").length;
  const retried: string[] = [];
  const queued: string[] = [];
  for (const id of run.nodes.filter((n) => n.status === "error").map((n) => n.id as string)) {
    if (!noDispatch && slots > 0) {
      // An old process that still runs owns the node: stop it first (node retry --force), never start a second one beside it.
    if (await nodeLiveJob(home, runId, id)) {
      errLine(`auto-retry: ${id} still has a live job; not retried`);
      continue;
    }
    const r = await retryDispatch(home, runId, id, override, false, "manual run retry", "", false);
      if (r.rc !== 0) return r.rc;
      retried.push(id);
      slots--;
    } else {
      // An old process that still runs owns the node: stop it first (node retry --force), never start a second one beside it.
    if (await nodeLiveJob(home, runId, id)) {
      errLine(`auto-retry: ${id} still has a live job; not retried`);
      continue;
    }
    const r = await retryDispatch(home, runId, id, override, true, "manual run retry", "", false);
      if (r.rc !== 0) return r.rc;
      queued.push(id);
    }
  }
  out(`retried: ${retried.join(",")}\nwaiting: ${queued.join(",")}\n`);
  return 0;
}

// ---- run sync ----------------------------------------------------------------------------------------

async function markStarted(home: string, runId: string, nodeId: string, state: string, at: string, source: string): Promise<void> {
  const run = await loadRun(home, runId);
  const n = run ? findNode(run, nodeId) : undefined;
  if (!n || !(n.status === "running" && n.seg_open && n.started_at == null)) return;
  await mutateRun(home, runId, (r, ctx) => {
    const x = findNode(r, nodeId);
    if (!x || nodeStateKey(x) !== state || !(x.status === "running" && x.seg_open && x.started_at == null)) return;
    const when = at || ctx.now;
    x.started_at = x.dispatched_at != null && when < x.dispatched_at ? x.dispatched_at : when;
    ev(ctx, "started", nodeId, "starting", "running", source);
  });
}

function tailLines(file: string): string[] {
  try {
    const lines = readFileSync(file, "utf8").replace(/\n$/, "").split("\n");
    return lines.slice(-LOG_TAIL_LINES).filter((l) => l.length > 0);
  } catch {
    return [];
  }
}

export async function runSync(args: string[]): Promise<number> {
  const home = orchHome();
  let lock = process.env.ORCH_SYNC_LOCK === "1";
  if (args.includes("--lock")) lock = true;
  const runArg = args[0] ?? "";
  const runId = runArg ? await resolveRun(home, runArg) : "";
  if (runId === null) return 1;
  if (runId) {
    const pre = await loadRun(home, runId);
    if (pre?.stopped === true) return (out(`run stopped: ${runId} (dispatch.ts run resume ${runId} --stopped)\n`), 0);
    if (pre?.paused === true) return (out(`run paused: ${runId} (dispatch.ts run resume ${runId})\n`), 0);
  }
  if (lock && runId) {
    const l = await acquireLock(home, `sync-${runId}`, 0, 0);
    if (!l) return (errLine(`run sync: a previous sync of ${runId} is still running, skipped`), 0);
    try {
      return await runSyncChecked(home, runId, args.slice(1));
    } finally {
      await l.release();
    }
  }
  return runSyncChecked(home, runId, args.slice(1));
}

async function runSyncChecked(home: string, runId: string, rest: string[]): Promise<number> {
  const rc = await runSyncBody(home, runId, rest);
  // With --no-retry the auto retry step (which checks the limits) does not run: check them here.
  if (rc === 0 && runId && rest.includes("--no-retry")) await limitsPaused(home, runId);
  return rc;
}

async function runSyncBody(home: string, runId: string, rest: string[]): Promise<number> {
  if (!runId) return (errLine(`usage: ${RUN_SYNC_USAGE}`), 2);
  let retry = true;
  for (const a of rest) {
    if (a === "--no-retry") retry = false;
    else if (a === "--verify-owners" || a === "--lock") continue;
    else return (errLine(`run sync: unknown argument ${a}`), 2);
  }
  const run0 = await loadRun(home, runId);
  if (!run0) return (errLine(`run ${runId}: unknown run`), 2);

  for (const n of run0.nodes) {
    if (n.status !== "running" || n.job_id == null) continue;
    const node = String(n.id);
    const job = String(n.job_id);
    const selectedState = nodeStateKey(n);
    const stillRunning = (x: typeof n | undefined) => x !== undefined && nodeStateKey(x) === selectedState;
    const jobDir = join(paths.jobs(home), job);
    const st = jobStatus(paths.jobs(home), job) ?? "done exit=unknown";
    const log = join(jobDir, "log");
    let tail = tailLines(log);
    if (tail.length === 0) tail = await hcJobTail(jobDir, LOG_TAIL_LINES);
    let cost: any = null;
    try {
      const c = JSON.parse(readFileSync(join(jobDir, "usage.json"), "utf8"));
      if (c && typeof c === "object" && !Array.isArray(c) && "usd" in c) cost = c;
    } catch {
      /* no cost sidecar */
    }
    if (st !== "running") {
      // A job that ended before any sync saw it running still gets a start time: the log's creation time.
      try {
        const ls = statSync(log);
        if (ls.size > 0) await markStarted(home, runId, node, selectedState, nowIso(new Date(Math.floor((ls.birthtimeMs || ls.mtimeMs) / 1000) * 1000)), "job-log-birth");
      } catch {
        /* no log */
      }
    }
    if (st === "running") {
      let size = 0;
      try {
        size = statSync(log).size;
      } catch {
        /* no log */
      }
      if (size > 0) await markStarted(home, runId, node, selectedState, nowIso(new Date(Math.floor(statSync(log).mtimeMs / 1000) * 1000)), "job-log");
    } else if (st === "done exit=0" || COMMIT_END_EXIT_CODES.has(st.replace(/^done exit=/, ""))) {
      const exitCode = st.replace(/^done exit=/, "");
      const commitHandoff = exitCode === "0" ? "" : commitLogHandoff(jobDir);
      const generatedHandoff = exitCode === "0" ? transcriptHandoff(jobDir) : "";
      const [runOut, nodeOut] = jobFile(jobDir, "node").split("/");
      const outDir = n.out_dir || paths.runOutDir(home, runOut || runId, nodeOut || node);
      const handoffFile = join(outDir, "handoff.md");
      let outcome = "";
      const committed = await mutateRunOnce(home, runId, async (r, ctx) => {
        const current = findNode(r, node);
        if (!stillRunning(current)) { return; }
        const ownHandoff = commitHandoff === "" && handoffProblem(handoffFile, n) === ""
          && !readFileSync(handoffFile, "utf8").startsWith("# Generated handoff");
        const attemptStartMs = Date.parse(String(n.dispatched_at ?? ""));
        const literalFile = commitHandoff === "" && !ownHandoff ? literalNodeOutHandoffSince(jobDir, attemptStartMs) : null;
        if (literalFile) {
          mkdirSync(outDir, { recursive: true });
          writeFileSync(handoffFile, `> Moved by run sync from ${literalFile}: the job wrote to a folder literally named $ORCH_NODE_OUT.\n\n${readFileSync(literalFile, "utf8")}`);
          await trashPath(home, literalFile);
          const literalDir = join(literalFile, "..");
          try {
            if ((await readdir(literalDir)).length === 0) await trashPath(home, literalDir);
          } catch {
            /* source directory is already gone */
          }
        }
        // The job wrote its handoff into the repo's agent-spec/ instead of $ORCH_NODE_OUT: copy it across.
        const specFile = commitHandoff === "" && !ownHandoff && !literalFile ? specHandoffSince(jobDir, attemptStartMs) : null;
        if (specFile) {
          mkdirSync(outDir, { recursive: true });
          writeFileSync(handoffFile, `> Copied by run sync from ${specFile}: the job wrote it to agent-spec/, not $ORCH_NODE_OUT.\n\n${readFileSync(specFile, "utf8")}`);
        }
        if (commitHandoff !== "" || (generatedHandoff !== "" && !ownHandoff && !literalFile && !specFile)) {
          mkdirSync(outDir, { recursive: true });
          if (!existsSync(handoffFile) || Bun.file(handoffFile).size === 0) {
            writeFileSync(handoffFile, commitHandoff || generatedHandoff);
            if (commitHandoff === "") recordMissingHandoffFeedback(home, runId, node);
          }
        }
        outcome = "error";
        if (commitHandoff === "" && !ownHandoff && !literalFile && !specFile) {
          setStatus(r, node, "error", "", EARLY_END_ERROR, "", "", ctx);
          return;
        }
        if (current?.prompt && !isEngineNode(runId, current) && !VERDICTS.includes(current.result?.verdict ?? "")) {
          setStatus(r, node, "error", "", "ended early without node result", "", "", ctx);
          return;
        }
        setStatus(r, node, "done", "", "", "", "", ctx);
        if (commitHandoff !== "" && !current?.result) {
          const x = findNode(r, node);
          if (x) x.result = { verdict: "full", summary: "Job added commits during the run.", follow_up: "none", at: ctx.now };
        }
        doneVerify(r, node, ctx);
        outcome = "done";
      });
      if (committed === 0 && outcome) { await hubNodeSettle(runId, node, outcome).catch(() => 0); }
    } else if (st.startsWith("done")) {
      const gone = st.startsWith("done exit=unknown") ? jobGoneNote(jobDir) : "";
      let failed = false;
      const committed = await mutateRunOnce(home, runId, (r, ctx) => {
        if (!stillRunning(findNode(r, node))) { return; }
        if (gone) ev(ctx, "note", node, "", "", gone);
        setStatus(r, node, "error", "", st.replace(/^done /, ""), "", "", ctx);
        failed = true;
      });
      if (committed === 0 && failed) { await hubNodeSettle(runId, node, "error").catch(() => 0); }
    }
    const captured = n.adapter === "freehand" ? await capturedFreehandSession(home, n) : undefined;
    await mutateRun(home, runId, (r) => {
      const x = findNode(r, node);
      if (!x || x.job_id !== job) return;
      if (captured !== undefined) { x.session = captured || null; }
      x.log_tail = tail;
      if (cost) x.cost = cost;
    });
  }
  const ownerLines = ownerReportLines(await ownersVerifyRun(home, runId, true));
  const stuckLines = await syncStuckAfterResult(home, runId).catch((e) => (errLine(`stuck-after-result: ${(e as Error).message}`), [] as string[]));
  if (retry) {
    const rc = await autoRetryErrors(home, runId);
    if (rc !== 0) return rc;
  }

  const run = (await loadRun(home, runId))!;
  const lines = run.nodes.map((n) => `${n.id}\t${n.status}`);
  lines.push(...ownerLines);
  const now = Math.floor(Date.now() / 1000);
  const stale = staleNodes(await activityRows(home, runId, run), await staleMinutes(home), now).join(",");
  const running = run.nodes.filter((n) => n.status === "running");
  const cap = await runCap(home, run.max_parallel);
  lines.push(
    "ready: " + run.nodes.filter((n) => n.status === "waiting" && nodeReady(run, n)).map((n) => n.id).join(","),
    `running: ${running.length}`,
    `slots: ${Number.isFinite(cap) ? Math.max(0, cap - running.length) : "unlimited"}`,
  );
  if (stale) lines.push("stale: " + stale);
  const stalled = running.filter((n) => n.stalled === true).map((n) => n.id);
  if (stalled.length) lines.push("stalled: " + stalled.join(","));
  const unowned = running.filter((n) => !n.owner && !n.job_id).map((n) => n.id);
  if (unowned.length) lines.push("unowned: " + unowned.join(","));
  lines.push(...stuckLines);
  for (const n of run.nodes) {
    if (n.report == null) continue;
    const p = n.report;
    lines.push(`reported: ${n.id} ${p.reported_by} model=${alt(p.model, "-")} in=${alt(p.input_tokens, "-")} out=${alt(p.output_tokens, "-")} usd=${alt(p.usd, "-")}`);
  }
  out(lines.join("\n") + "\n");
  return 0;
}

const quotaLike = (n: Record<string, any>): boolean =>
  limitFailure(n) || /401|unauthori[sz]ed|authentication|\bauth\b|invalid model\b|model_not_found|unknown model/i.test(failureText(n));

const localProfile = (p: any): boolean => p.route === "local" || ["local", "ollama", "lmstudio", "llamacpp"].includes(String(p.harness));

// Checks the run's spend and usage limits (pauses the run on a new hit, prints it) and says whether the run is paused now.
async function limitsPaused(home: string, runId: string): Promise<boolean> {
  const { checkLimits } = await import("./limits.ts");
  const { hitText } = await import("../limits.ts");
  for (const h of await checkLimits(home, runId).catch(() => [])) errLine(`limit reached: ${hitText(h)} (run paused)`);
  return (await loadRun(home, runId))?.paused === true;
}

async function autoRetryErrors(home: string, runId: string): Promise<number> {
  // Limits read the usd the jobs and owner-fill just recorded: a hit pauses the run, and a paused run retries nothing.
  if ((await limitsPaused(home, runId)) === true) return 0;
  const run = await loadRun(home, runId);
  if (!run || run.status !== "running" || run.paused || run.stopped) return 0;
  const doc = await loadProfilesDoc(home);
  const max = maxAttemptsOf(doc);
  if (max === null) {
    errLine("settings.max_attempts must be -1 or an integer >= 1");
    return 2;
  }
  if (max === 1) return 0;
  let slots = (await runCap(home, run.max_parallel)) - run.nodes.filter((n) => n.status === "running").length;
  const eligible = (n: (typeof run.nodes)[number]) => n.status === "error" && n.prompt && !n.hold && !n.temp_hold &&
    !n.limit_reached && !n.needs_user?.trim() && attemptsAllow(max, n);
  const unscheduled = run.nodes.filter(n => eligible(n) && !n.next_retry_at)
    .map(n => ({ id: String(n.id), state: nodeStateKey(n) }));
  if (unscheduled.length) {
    const rc = await mutateRunOnce(home, runId, (r, ctx) => {
      if (r.status !== "running" || r.paused || r.stopped) { return; }
      for (const { id, state } of unscheduled) {
        const x = findNode(r, id);
        if (x && eligible(x) && !x.next_retry_at && nodeStateKey(x) === state) { x.next_retry_at = nextRetryAt(x, ctx.now); }
      }
    });
    if (rc !== 0) { return rc; }
  }
  const now = Math.floor(Date.now() / 1000);
  const due = run.nodes.filter(n => eligible(n) && retryDue(n, now))
    .map(n => ({ id: String(n.id), state: nodeStateKey(n), attempt: attemptCount(n), status: String(n.status), scheduled: true }));
  const retried: string[] = [];
  for (const plan of due) {
    if (slots <= 0) break;
    const { id } = plan;
    const cur = await loadRun(home, runId);
    if (!cur || cur.status !== "running" || cur.paused || cur.stopped) { break; }
    const n = findNode(cur, id);
    if (!n || !eligible(n) || nodeStateKey(n) !== plan.state || !retryDue(n, now)) { continue; }
    const profile = String(n.profile ?? "");
    if (n.adapter === "freehand") {
      const block = await freehandAutoBlock(home, n);
      if (block) {
        errLine(`auto-retry: ${id} ${block}; use node retry to start a new attempt.`);
        continue;
      }
    }
    let override = "";
    // A node with its own model pin keeps its profile: it waits and retries, it never moves.
    const pinned = ((n.dispatch_args ?? []) as string[]).some((arg) => arg === "--model" || arg.startsWith("--model="));
    if (profile && n.adapter !== "freehand" && !pinned && quotaLike(n)) {
      const disabled = (doc.settings?.disabled_harnesses ?? []) as string[];
      const source = doc.profiles?.[profile];
      const options = { policy: String(source?.routing_policy ?? n.routing_policy ?? ""), dataPolicy: String(run.data_policy ?? n.data_policy ?? "") };
      const attempted = new Set(((n.attempts ?? []) as any[]).map((attempt) => String(attempt.profile ?? "")).filter(Boolean));
      const fallback = String(source?.fallback ?? "");
      // A paid profile is a fallback only when the user configured it on a paid source. Never a local one.
      const freeOnlyNode = freeOnly(doc) || profileIsFree(source) || (cur as any).sandbox === true || (n as any).sandbox === true;
      const limited = limitFailure(n);
      const groupOf = (name: string) => quotaGroup(name, doc);
      const cooling = limitedUntil(cur.nodes, groupOf, now);
      const allowed = Object.entries<any>(doc.profiles ?? {})
        .filter(([name, p]) => name !== profile && p.enabled !== false && !disabled.includes(effectiveHarness(doc, p)) && profileAllowedFor(doc, name, "runs") && profileEligible(p, options) && !localProfile(p) && (profileIsFree(p) || (!freeOnlyNode && name === fallback)))
        .sort(([, a], [, b]) => Number(b.priority ?? 5) - Number(a.priority ?? 5) || String(a.harness).localeCompare(String(b.harness)));
      // A limited profile comes back when its cooldown ends; any other failure is not tried twice.
      const candidates = allowed.filter(([name]) => !cooling.has(groupOf(name)) && (limited || !attempted.has(name)));
      const fallbackProfile = candidates.find(([name]) => name === fallback)?.[0];
      override = fallbackProfile || candidates[0]?.[0] || "";
      if (limited && !override && cooling.has(groupOf(profile))) {
        const until = Math.min(...[profile, ...allowed.map(([name]) => name)].map((name) => cooling.get(groupOf(name)) ?? Infinity));
        const rc = await mutateRunOnce(home, runId, (r, ctx) => {
          const x = findNode(r, id);
          if (!x || nodeStateKey(x) !== plan.state) { return; }
          x.next_retry_at = nowIso(new Date(until * 1000));
          ev(ctx, "note", id, "", "", `every eligible profile is limited; waiting until ${x.next_retry_at}`);
        });
        if (rc !== 0) return rc;
        continue;
      }
    }
    let reason = "auto retry";
    if (override && override !== profile) reason = `auto retry: quota/rate/auth matched; fallback profile ${override}`;
    else if (quotaLike(n)) reason = "auto retry: quota/rate/auth matched; no usable fallback";
    // An old process that still runs owns the node: stop it first (node retry --force), never start a second one beside it.
    if (await nodeLiveJob(home, runId, id)) {
      errLine(`auto-retry: ${id} still has a live job; not retried`);
      continue;
    }
    // An early end first gets one resume of the same session that asks for the handoff, before any replacement attempt.
    const earlyEnd = n.error === EARLY_END_ERROR && Number(n.resumes ?? 0) === 0 && !limitFailure(n);
    if (earlyEnd) reason = "auto retry: early end, resume once for the handoff";
    const tripped = override || profile ? breakerRefusal(cur, await loadRunEvents(home, runId), override || profile, Date.now()) : null;
    if (tripped) {
      errLine(`auto-retry: ${id} not retried: ${tripped}`);
      continue;
    }
    const r = await retryDispatch(home, runId, id, override, false, reason, "", false, earlyEnd, false, plan);
    if (r.rc !== 0) return r.rc;
    retried.push(id);
    slots--;
  }
  if (retried.length) errLine(`auto-retried: ${retried.join(",")}`);
  return 0;
}

// ---- prune -------------------------------------------------------------------------------------------

function parseAge(spec: string): number | null {
  let num = spec;
  let unit = 86400;
  if (spec.endsWith("d")) num = spec.slice(0, -1);
  else if (spec.endsWith("h")) {
    num = spec.slice(0, -1);
    unit = 3600;
  }
  return /^[0-9]+$/.test(num) ? Number(num) * unit : null;
}

async function prunePath(home: string, path: string, dry: boolean, write: (s: string) => void): Promise<void> {
  const p = path.replace(/\/+$/, "");
  if (!existsSync(p)) return;
  if (dry) return write(`would prune: ${p}\n`);
  if (await trashPath(home, p)) write(`pruned: ${p}\n`);
}

export async function prune(args: string[], write: (s: string) => void = out, quiet = false): Promise<number> {
  let spec = "";
  let dry = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--older-than") spec = args[++i] ?? "";
    else if (args[i] === "--dry-run") dry = true;
    else return (errLine(`prune: unknown argument ${args[i]}`), 2);
  }
  const home = orchHome();
  if (!(await ensureHome(home))) return 1;
  const doc = await loadProfilesDoc(home);
  if (!spec) spec = `${settingFrom(doc, "retention_days", String(RETENTION_DEFAULT_DAYS))}d`;
  const maxAge = parseAge(spec);
  if (maxAge === null) return (errLine(`prune: --older-than expects <N>d, <N>h or <N>\n  usage: ${PRUNE_USAGE}`), 2);
  const cutoff = Math.floor(Date.now() / 1000) - maxAge;
  const kept = new Set<string>();
  let pruned = 0;
  for (const id of await runIds(home)) {
    const r = await loadRun(home, id);
    if (!r) continue;
    const jobs = r.nodes.map((n) => n.job_id).filter((j) => j).map(String);
    const fin = r.finished ? epochOf(String(r.finished)) : null;
    if (RUN_STATUSES.includes(r.status) && fin !== null && fin < cutoff && !isArchived(home, id)) {
      for (const j of jobs) await prunePath(home, join(paths.jobs(home), j), dry, write);
      await prunePath(home, join(paths.runs(home), String(r.run_id)), dry, write);
      pruned++;
      continue;
    }
    for (const j of jobs) kept.add(j);
  }
  for (const j of (await readdir(paths.jobs(home)).catch(() => [] as string[])).sort()) {
    const ec = join(paths.jobs(home), j, "exit_code");
    const st = await stat(ec).catch(() => null);
    if (!st || kept.has(j)) continue;
    if (!(Math.floor(st.mtimeMs / 1000) < cutoff)) continue;
    await prunePath(home, join(paths.jobs(home), j), dry, write);
  }
  const lp = () => loopCommands["loop prune"]([String(cutoff), dry ? "1" : "0"]);
  if (quiet) await captured({}, lp);
  else await lp();
  write(`${dry ? "would prune" : "pruned"} ${pruned} run(s) older than ${spec}\n`);
  return 0;
}

async function autoPrune(home: string): Promise<void> {
  for (const r of await archiveFinishedRuns(home, false).catch(() => [])) {
    if (r.status === "error") errLine(`archive ${r.runId} failed: ${r.reason}`);
  }
  const days = settingFrom(await loadProfilesDoc(home), "retention_days", String(RETENTION_DEFAULT_DAYS));
  if (!/^[0-9]+$/.test(days) || Number(days) <= 0) return;
  await prune(["--older-than", `${days}d`], () => undefined, true).catch(() => 0);
}
