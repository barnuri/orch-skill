// `node dispatch`, `node retry`, `run finish`. Ported from lib/runs/runs.sh (cmd_node_dispatch, node_retry_dispatch,
// cmd_node_retry, cmd_run_finish). The job itself starts through spawnNode (core/adapters).
import { SERVICE_START_ENV, serviceStartBlocked, type PauseRun } from "../runs/automation-pause.ts";
import { nextNodeEpoch, nodeStateKey } from "../../../../src/shared/node-state-key.ts";
import { attemptCount } from "../../../../src/shared/attempt-count.ts";
import { profileAllowedFor, usageRefusal } from "../../../../src/shared/profile-usage.ts";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { loadHold, waitForLoad } from "../state/load.ts";
import { adapterModel, loadEnv, spawnNode } from "../adapters/spawn.ts";
import { capturedFreehandSession, explicitFreehandResume, freehandSession } from "../adapters/freehand-session.ts";
import { gitToplevel, resolveNodeRepo } from "../runs/repo.ts";
import { HubError, hubNodeExpect } from "../adapters/hub.ts";
import { effectiveHarness, modelIdResolve, modelSlugResolve, nodeModelOverride } from "../adapters/routing.ts";
import { isHubModel, isSmartAutoModel, mergeSmartAuto, modelArg, smartAutoTierOf } from "../adapters/smart-auto.ts";
import { orchHome, paths } from "../state/home.ts";
import { loadRun, saveRun, type RunState } from "../state/store.ts";
import { jobStatus } from "../state/proc.ts";
import { isAnyProfileMode } from "../any-profile.ts";
import { readAnySnapshot, resolveAnyForAttempt } from "./any-profile-cli.ts";
import { loadProfilesDoc } from "../state/settings.ts";
import { acquireLock } from "../state/lock.ts";
import { archiveAttempt, ev, findNode, handoffProblem, nodeSmartAutoGlobs, OpError, setStatus } from "../runs/node.ts";
import { TransientRefusal, errLine, mutateRun, mutateRunOnce, resolveRun, RUN_LOCK_SLEEP_MS, RUN_LOCK_TRIES } from "./node.ts";
import { inboxFiles, markDelivered, readMsg } from "./inbox.ts";
import { pauseGuard } from "./pause.ts";
import { closureProblems } from "../runs/closure.ts";
import { learningAfterFinish } from "./suggest.ts";
import { expandNodeOut } from "../runs/node-out.ts";
import { EARLY_END_ERROR } from "../runs/quick-deaths.ts";
import { jobOfStart, unadoptedJob, type StartReservation } from "../runs/start-reservation.ts";
import { breakerRefusal, loadRunEvents } from "../runs/profile-breaker.ts";
import { previousJobBlock, tempHoldBlock } from "../runs/node-recovery.ts";
import { attemptsAllow, freehandAutoBlock, maxAttemptsOf, retryDue, slotsFree } from "../runs/retry-eligibility.ts";

/** Exit code of a wake refused for a reason that can pass later (slots, backoff, live job, breaker): the caller keeps its claim free. */
export const WAKE_TRANSIENT_RC = 75;

export const NODE_DISPATCH_USAGE = "dispatch.ts node dispatch <run-id> <node-id> (--profile <name> | <adapter>) <prompt|@file> [--sa-include GLOBS] [--sa-exclude GLOBS] [args...]";
export const NODE_RETRY_USAGE = "dispatch.ts node retry <run-id> <node-id> [--profile P | <adapter>] [--no-dispatch] [--force] [--auto --expected-attempt N --expected-status error|done --expected-state KEY] [--early-end [--wake]] [<prompt|@file>]";
export const RUN_FINISH_USAGE = "dispatch.ts run finish <run-id> [--status done|error|cancelled] [--force --reason T] [--cover-stopped] [--no-gate]";
export const RUN_RETRY_USAGE = "dispatch.ts run retry <run-id> [--profile P] [--no-dispatch]";
const RUN_STATUSES = ["done", "error", "cancelled"];
export const VALID_HARNESSES = ["claude", "cursor-agent", "opencode", "local-llm", "copilot", "pi", "codex", "aider", "goose", "kilo", "cline", "antigravity", "freehand", "gemini", "amp", "grok", "dsh", "droid", "qwen", "kimi", "crush", "hermes", "junie", "mini", "openhands", "auggie", "letta", "roo"];
export const ADAPTER_NAMES = ["claude-native", ...VALID_HARNESSES];

const dispatchPath = () => process.env.ORCH_DISPATCH || join(import.meta.dir, "../../scripts/dispatch.ts");

export async function nodeOutDir(home: string, runId: string, nodeId: string, run?: RunState | null): Promise<string> {
  const r = run ?? (await loadRun(home, runId));
  const rec = r ? findNode(r, nodeId)?.out_dir : "";
  return rec ? String(rec) : join(home, "runs", runId, "out", nodeId);
}

async function readTrim(file: string): Promise<string> {
  return (await Bun.file(file).text().catch(() => "")).trim();
}

const NODE_LOCK_TRIES = 600;
const NODE_LOCK_SLEEP_MS = 50;
const wakeChains = new Map<string, Promise<unknown>>();
const nodeChains = new Map<string, Promise<unknown>>();

// One dispatch or retry per node at a time: an in-process chain (the lock file is per pid, so two callers in one
// process would both pass it) and a lock file (two processes). A caller that waits finds the node already running
// and the live job, and refuses; so a node never gets two jobs.
export class LockBusyError extends OpError {}
const WAKE_LOCK_TRIES = 20; // wake never blocks long: about 1 s, then a transient 75

export async function withNodeLock<T>(home: string, runId: string, nodeId: string, fn: () => Promise<T>, tries = NODE_LOCK_TRIES): Promise<T> {
  const key = `${home}\0${runId}/${nodeId}`;
  const prev = nodeChains.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(async () => {
    const lock = await acquireLock(home, `node-${runId}-${nodeId}`, tries, NODE_LOCK_SLEEP_MS);
    if (!lock) throw new LockBusyError(`node ${nodeId}: another dispatch or retry holds its lock`);
    try {
      return await fn();
    } finally {
      await lock.release();
    }
  });
  nodeChains.set(key, run);
  try {
    return await run;
  } finally {
    if (nodeChains.get(key) === run) nodeChains.delete(key);
  }
}

// node_live_job: the job id of a live job bound to this node, or null.
export async function nodeLiveJob(home: string, runId: string, nodeId: string): Promise<string | null> {
  const names = await readdir(paths.jobs(home)).catch(() => [] as string[]);
  for (const job of names.sort()) {
    if ((await readTrim(join(paths.jobs(home), job, "node"))) !== `${runId}/${nodeId}`) continue;
    // Covers a Herdr job whose pane script has not written its pid yet.
    if (jobStatus(paths.jobs(home), job) === "running") return job;
  }
  return null;
}

async function inboxRulesBlock(run: RunState, runId: string, node: string): Promise<string> {
  const rules = ((run.rules ?? []) as any[]).map((r) => `- ${r.text}`).join("\n");
  let s = rules ? `## Run rules\n\n${rules}\n\n` : "";
  s += `Messages: the orchestrator can send you messages. Read them with \`dispatch.ts node inbox ${runId} ${node}\` between steps. Ask the orchestrator with \`dispatch.ts node ask ${runId} ${node} "<question>"\`.\n`;
  return s;
}

async function inboxRetryPrefix(home: string, runId: string, node: string, pending: string[]): Promise<string> {
  let body = "";
  for (const f of await inboxFiles(home, runId, node)) {
    const m = await readMsg(f);
    if (m.status !== "pending" || m.kind === "answer") continue;
    body += `- [${m.id} from ${m.from}] ${m.text}\n`;
    pending.push(f);
  }
  return body ? `# Messages sent while you were not running\n\n${body}\n` : "";
}

async function inboxAnswersPrefix(home: string, runId: string, node: string, pending: string[]): Promise<string> {
  let body = "";
  for (const f of await inboxFiles(home, runId, node)) {
    const m = await readMsg(f);
    if (m.kind !== "answer" || m.status !== "pending") continue;
    body += `- ${m.text}\n`;
    pending.push(f);
  }
  return body ? `Unread answers from the coordinator:\n${body}\n` : "";
}

export interface DispatchOpts {
  /** Retry and advance bind the waiting reservation to the selected attempt. */
  expectedAttempt?: number;
  expectedState?: string;
  automatic?: boolean;
  /** The service starts this by itself (not a person or a coordinator). */
  service?: boolean;
  storedPrompt?: string;
  force?: boolean;
  resume?: string;
  /** The caller already holds the node lock (retry). */
  locked?: boolean;
  /** Repo a person dispatches from (git toplevel of their cwd). Recorded on the node. Orch's own dispatches leave it unset. */
  repo?: string;
  /** Nodes whose repo may stand in for this node's (a requirement's implementers) when the node has none yet. */
  repoHint?: string[];
}

// Starts a waiting node. rest = (--profile P | adapter) <prompt> [args...], or <prompt> alone (the node's profile).
export async function dispatchNodeJob(home: string, runId: string, nodeId: string, restIn: string[], o: DispatchOpts = {}): Promise<{ rc: number; jobId: string }> {
  if (o.locked) return dispatchNodeJobLocked(home, runId, nodeId, restIn, o);
  if (process.env.ORCH_LOAD_GATE === "1") {
    const held = await waitForLoad(home);
    if (held) return (errLine(`node dispatch: ${nodeId} held: ${held}`), { rc: 75, jobId: "" });
  } else {
    const h = await loadHold(home);
    if (h) errLine(`warning: ${h}: starting ${nodeId} anyway (manual dispatch)`);
  }
  try {
    return await withNodeLock(home, runId, nodeId, () => dispatchNodeJobLocked(home, runId, nodeId, restIn, { ...o, locked: true }));
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    errLine(e.message);
    return { rc: e instanceof LockBusyError ? 75 : 2, jobId: "" };
  }
}

async function dispatchNodeJobLocked(home: string, runId: string, nodeId: string, restIn: string[], o: DispatchOpts): Promise<{ rc: number; jobId: string }> {
  const fail = (m: string, rc = 2) => (errLine(m), { rc, jobId: "" });
  let rest = [...restIn];
  const run = await loadRun(home, runId);
  if (!run) return fail(`run ${runId}: unknown run`);
  const node = findNode(run, nodeId);
  if (!node) return fail(`node ${nodeId}: not in this run`);
  if (node.status !== "waiting") return fail(`node dispatch: ${nodeId} is ${node.status}, not waiting`);
  const automatic = o.automatic ?? (process.env.ORCH_AUTO_DISPATCH === "1");
  const service = o.service === true || process.env[SERVICE_START_ENV] === "1";
  const expected = o.expectedAttempt ?? attemptCount(node);
  const expectedState = o.expectedState ?? nodeStateKey(node);
  // A spawned job is recorded even when a hold or a switch changed since: only the node itself must be unchanged.
  const checkNode = (current: RunState) => {
    const x = findNode(current, nodeId);
    if (!x || nodeStateKey(x) !== expectedState || x.status !== "waiting" || attemptCount(x) !== expected || x.job_id !== node.job_id || (o.storedPrompt !== undefined && x.job_id)) {
      throw new OpError(`node dispatch: ${nodeId}: waiting reservation changed`);
    }
    return x;
  };
  const checkStart = (current: RunState) => {
    const x = checkNode(current);
    if (current.stopped) {
      throw new OpError(`node dispatch: ${nodeId}: run stopped (dispatch.ts run resume ${runId} --stopped)`);
    }
    if (automatic && (current.status !== "running" || current.paused || current.stopped || x.hold || x.limit_reached || x.needs_user?.trim())) {
      throw new OpError(`node dispatch: ${nodeId}: held, paused or over its limit`);
    }
    if (serviceStartBlocked(current as unknown as PauseRun, service)) {
      throw new OpError(`node dispatch: ${nodeId}: automation is off or paused for this run`);
    }
    if (x.hold && !o.force && process.env.ORCH_NODE_DISPATCH_FORCE !== "1") {
      throw new OpError(`node dispatch: ${nodeId}: held: ${x.hold}; clear it (node update --clear-hold) or pass --force`);
    }
    if (automatic || (!o.force && process.env.ORCH_NODE_DISPATCH_FORCE !== "1")) {
      const reason = tempHoldBlock(x) ?? previousJobBlock(home, x);
      if (reason) { throw new LockBusyError(`node dispatch: ${nodeId}: ${reason}`); }
    }
    return x;
  };
  const orphan = !o.force && unadoptedJob(home, node);
  if (orphan) {
    errLine(`node dispatch: ${nodeId}: recording job ${orphan.jobId}, which already finished; no new start`);
    return recordStarted(home, runId, nodeId, orphan.jobId, orphan.reservation, checkNode);
  }
  checkStart(run);
  if (automatic || (!o.force && process.env.ORCH_NODE_DISPATCH_FORCE !== "1")) {
    const live = await nodeLiveJob(home, runId, nodeId);
    if (live) return fail(`node dispatch: ${nodeId} already has live job ${live}; pass --force to start another`);
  }
  if (rest[0] !== "--profile" && !ADAPTER_NAMES.includes(rest[0] ?? "")) {
    const p = String(node.profile_role || node.profile || "");
    if (!p) return fail(`node dispatch: ${nodeId} has no profile; pass --profile or an adapter`);
    rest = ["--profile", p, ...rest];
  }
  const isProfile = rest[0] === "--profile";
  let targetName = isProfile ? rest[1] ?? "" : rest[0]!;
  // Any-profile role: resolve to one exact permitted profile for this attempt. Explicit profiles skip this block.
  const anyRole = isProfile && isAnyProfileMode(targetName) ? targetName : "";
  if (anyRole) {
    const picked = await (async () => { const cat = await loadProfilesDoc(home); return resolveAnyForAttempt(cat, anyRole, node, run, await readAnySnapshot(cat)); })();
    if (!picked.ok) return fail(`node dispatch: ${nodeId}: ${anyRole}: ${picked.error}`);
    targetName = picked.name;
    rest[1] = picked.name;
  }
  const promptIdx = isProfile ? 2 : 1;
  if (isProfile && !o.force) {
    const why = breakerRefusal(run, await loadRunEvents(home, runId), targetName, Date.now());
    if (why) return fail(`node dispatch: ${nodeId}: ${why}`);
  }
  const pendingMessages: string[] = [];
  const rawPrompt = rest[promptIdx] ?? "";
  const nodeGoal = String(node.label ?? "");
  let prompt = appendNodeGoal(rawPrompt, nodeGoal);
  if (!rawPrompt.startsWith("@")) {
    let inject = "";
    if (((run.rules ?? []) as any[]).length > 0) inject = await inboxRulesBlock(run, runId, nodeId);
    inject += await inboxRetryPrefix(home, runId, nodeId, pendingMessages);
    const answers = await inboxAnswersPrefix(home, runId, nodeId, pendingMessages);
    if (inject || answers) prompt = `${answers}${rawPrompt}\n\n${inject}`;
  }
  const passArgs: string[] = [];
  let argDataPolicy = "";
  let seenDataPolicy = false;
  const filters = { include: node.sa_include as string[] | undefined, exclude: node.sa_exclude as string[] | undefined };
  for (let i = promptIdx + 1; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--") { passArgs.push(...rest.slice(i)); break; }
    if (arg === "--sa-include" || arg === "--sa-exclude") {
      filters[arg === "--sa-include" ? "include" : "exclude"] = nodeSmartAutoGlobs(rest[++i], `node dispatch: ${arg}`);
    } else if (arg === "--data-policy") {
      const v = rest[++i] ?? "";
      if (seenDataPolicy) return fail("node dispatch: --data-policy given more than once");
      seenDataPolicy = true;
      if (v !== "no-train" && v !== "may-train") return fail("node dispatch: --data-policy must be no-train or may-train");
      argDataPolicy = v;
    } else { passArgs.push(arg); }
  }

  // The job runs in the node's repo, never in the cwd of whichever process dispatches (the dashboard service for heal, retry and advance).
  const found = o.repo ? { repo: o.repo, from: "caller" } : await resolveNodeRepo(home, runId, run, nodeId, o.repoHint ?? []);
  if (!found.repo || !existsSync(found.repo)) {
    const why = found.repo ? `repo ${found.repo} does not exist` : "no repo is known for this node, its parent or linked nodes, or the run";
    const reason = `dispatch refused: ${why}. Set it: run the dispatch from the repo, or dispatch.ts node dispatch ${runId} ${nodeId} ... from its checkout`;
    await mutateRunOnce(home, runId, (r) => { checkStart(r).needs_user = reason; });
    return fail(`node dispatch: ${nodeId}: ${reason}`);
  }

  const outDir = await nodeOutDir(home, runId, nodeId, run);
  if (prompt.startsWith("@")) {
    const text = await Bun.file(prompt.slice(1)).text().catch(() => null);
    if (text !== null) prompt = withHandoffFooter(text, outDir, runId, nodeId);
  } else {
    prompt = withHandoffFooter(prompt, outDir, runId, nodeId);
  }
  const attempt = expected + 1;
  const cat = await loadProfilesDoc(home);
  const profileSpec = isProfile ? cat.profiles?.[targetName] : undefined;
  const loadedEnv = await loadEnv(home);
  const ov = isProfile ? nodeModelOverride(cat, targetName, String(node.model_id || node.model || "")) : { modelId: "", error: "" };
  if (ov.error) { throw new OpError(`node dispatch: ${nodeId}: ${ov.error}`); }
  const selectedId = isProfile ? ov.modelId || loadedEnv.ORCH_MODEL_ID || modelIdResolve(cat, targetName) || "" : "";
  const ref = selectedId || String(profileSpec?.model ?? "");
  const flags = Array.isArray(profileSpec?.flags) ? profileSpec.flags.filter((flag: unknown) => flag !== null && flag !== false).map(String) : [];
  const explicitModel = modelArg([...flags, ...passArgs]);
  const targetModel = explicitModel || (isProfile ? modelSlugResolve(cat, targetName, ref) ?? ref : adapterModel(targetName, loadedEnv));
  const tags = cat.models?.[selectedId]?.tags;
  const hubRoute = isHubModel(targetModel, explicitModel ? "" : selectedId) || (!explicitModel && Array.isArray(tags) && tags.includes("hub"));
  const smartRoute = hubRoute && isSmartAutoModel(targetModel);
  const { policy, includeOverride } = hubRoute ? mergeSmartAuto(profileSpec?.smart_auto, filters, loadedEnv) : { policy: {}, includeOverride: undefined };
  const tier = String(node.tier || policy.tier || smartAutoTierOf(targetModel));
  const policies = [run.data_policy, node.data_policy, process.env.ORCH_TASK_DATA_POLICY, argDataPolicy].map(String).filter((v) => v === "no-train" || v === "may-train");
  const effectiveDataPolicy = policies.includes("no-train") ? "no-train" : policies[0] ?? "";
  const env: Record<string, string> = {
    ORCH_NODE_OUT: outDir,
    ORCH_NODE_GOAL: nodeGoal,
    ORCH_NODE_GOAL_FILE: join(outDir, "goal.md"),
    ORCH_RUN_ID: runId,
    ORCH_NODE_ID: nodeId,
    ORCH_NODE_LABEL: String(node.label ?? nodeId),
    ORCH_DISPATCH: dispatchPath(),
    HARNESS_ORCH_HOME: home,
    ORCH_NODE_ATTEMPT: String(attempt),
    ORCH_NODE_ROLE: String(node.role ?? ""),
    ORCH_NODE_TIER: tier,
    ORCH_NODE_ACCEPTANCE: String(node.acceptance ?? ""),
    ORCH_NODE_SMART_AUTO_POLICY: JSON.stringify(policy),
    ORCH_SMART_AUTO_HUB_ROUTE: hubRoute ? "1" : "0",
    ...(effectiveDataPolicy ? { ORCH_TASK_DATA_POLICY: effectiveDataPolicy } : {}),
  };
  if ((run as any).muted === true) env.ORCH_MUTED = "1";
  // Sandbox run or node: loadProfile refuses paid, unknown-price and local routes for every dispatch and retry.
  if ((run as any).sandbox === true || (node as any).sandbox === true) env.ORCH_SANDBOX = "1";
  if (ov.modelId) { env.ORCH_MODEL_ID = ov.modelId; }
  // Keep dispatch overrides even when the preflight refuses the job.
  if (filters.include !== node.sa_include || filters.exclude !== node.sa_exclude || includeOverride) {
    const rc = await mutateRunOnce(home, runId, (r, ctx) => {
      const n = checkStart(r);
      if (filters.include !== undefined) { n.sa_include = filters.include; }
      if (filters.exclude !== undefined) { n.sa_exclude = filters.exclude; }
      if (includeOverride) { ev(ctx, "warning", nodeId, "", "", `${includeOverride} replaces the profile Smart Auto include list`); }
    });
    if (rc !== 0) { return { rc, jobId: "" }; }
  }
  if (smartRoute) {
    try {
      await hubNodeExpect(home, runId, nodeId, loadedEnv, { ...policy, tier: tier || "balance", role: String(node.role ?? ""), worker: `${runId}/${nodeId}/${attempt}`, parent: runId });
    } catch (error) {
      if (!(error instanceof HubError)) { throw error; }
      return fail(error.message, error.rc);
    }
  }
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT && process.env.OTEL_SDK_DISABLED?.trim().toLowerCase() !== "true") {
    // APM: persist the trusted run/node trace context (state.json `apm`) so later CLI calls link to it.
    const { persistChild, ctxOf, parseTraceparent, formatTraceparent } = await import("../apm.ts");
    let tp = "";
    const rc = await mutateRunOnce(home, runId, (r) => {
      checkStart(r);
      const x: any = r;
      x.apm ??= persistChild(parseTraceparent(process.env.TRACEPARENT), null);
      const n = findNode(r, nodeId) as any;
      if (!n) return;
      if (!n.apm || n.apm.ended) n.apm = persistChild(ctxOf(x.apm), x.apm.span_id);
      tp = formatTraceparent(ctxOf(n.apm));
    });
    if (rc !== 0) { return { rc, jobId: "" }; }
    if (tp) env.TRACEPARENT = tp;
  }
  const reservation: StartReservation = {
    id: crypto.randomUUID(),
    attempt: expected,
    pid: process.pid,
    tier,
    repo: found.repo,
    hub_route: hubRoute,
    profile_role: anyRole,
    prompt: o.storedPrompt ?? rawPrompt,
    dispatch_args: passArgs,
    data_policy: effectiveDataPolicy,
    messages: pendingMessages,
  };
  // The node lock serializes starts. The last check, the reservation and the spawn invocation run under the run
  // lock, so a hold or a switch lands before the start (refused here) or after it (sees the reservation).
  const lock = await acquireLock(home, `run-${runId}`, RUN_LOCK_TRIES, RUN_LOCK_SLEEP_MS);
  if (!lock) { return fail(`run ${runId}: state is locked by another writer`, 75); }
  let jobId: string;
  let reserved = false;
  try {
    let started: ReturnType<typeof spawnNode>;
    try {
      const current = await loadRun(home, runId);
      if (!current) { return fail(`run ${runId}: unknown run`); }
      const target = checkStart(current);
      try {
        await mkdir(outDir, { recursive: true });
        await Bun.write(join(outDir, "goal.md"), `${nodeGoal}\n`);
      } catch {
        return fail(`node dispatch: cannot create ${outDir}`, 1);
      }
      target.start_reservation = reservation;
      await saveRun(home, runId, current);
      reserved = true;
      started = spawnNode({ home, runId, nodeId, target: { kind: isProfile ? "profile" : "adapter", name: targetName }, prompt, args: passArgs, env: { ...env, ORCH_BIND_NODE: `${runId}/${nodeId}`, ORCH_START_ID: reservation.id }, repo: found.repo, resumeSession: o.resume || process.env.ORCH_RESUME_SESSION || undefined });
      // Observe an immediate adapter rejection while releasing the lock.
      started.catch(() => undefined);
    } finally {
      await lock.release();
    }
    ({ jobId } = await started);
  } catch (e) {
    if (reserved) { await dropReservation(home, runId, nodeId, reservation.id); }
    if (e instanceof OpError) { throw e; }
    return { rc: Number((e as { code?: unknown }).code) || 1, jobId: "" };
  }
  const jobDir = join(paths.jobs(home), jobId);
  await Bun.write(join(jobDir, "node"), `${runId}/${nodeId}\n`);
  return recordStarted(home, runId, nodeId, jobId, reservation, checkNode);
}

// A failed start frees the node for holds, unless its job exists and may still have to be adopted.
async function dropReservation(home: string, runId: string, nodeId: string, id: string): Promise<void> {
  if (jobOfStart(home, id)) return;
  await mutateRunOnce(home, runId, (r) => {
    const n = findNode(r, nodeId);
    if (n?.start_reservation?.id === id) { delete n.start_reservation; }
  });
}

async function recordStarted(home: string, runId: string, nodeId: string, jobId: string, res: StartReservation, checkNode: (r: RunState) => any): Promise<{ rc: number; jobId: string }> {
  const jobDir = join(paths.jobs(home), jobId);
  const adapter = await readTrim(join(jobDir, "adapter"));
  const [profile, session, model, modelId] = await Promise.all(["profile", "session", "model", "model_id"].map((f) => readTrim(join(jobDir, f))));
  const transport = adapter === "claude" || adapter === "opencode" || (res.hub_route && (adapter === "pi" || adapter === "copilot")) ? "headers" : adapter === "claude-native" ? "" : "preset-model";
  const rc = await mutateRunOnce(home, runId, (r, ctx) => {
    const n = checkNode(r);
    delete n.start_reservation;
    if (!n.tier && res.tier) n.tier = res.tier;
    n.repo = res.repo;
    if (String(n.needs_user ?? "").startsWith("dispatch refused:")) n.needs_user = null;
    n.metadata_transport = transport || null;
    n.worker_identity = transport === "headers" ? `${runId}/${nodeId}/${res.attempt + 1}` : null;
    setStatus(r, nodeId, "running", jobId, "", "", "", ctx, true);
    if (adapter) n.adapter = adapter;
    if (profile) n.profile = profile;
    if (res.profile_role) n.profile_role = res.profile_role;
    if (adapter === "freehand") { n.session = freehandSession(session) || null; }
    else if (session) { n.session = session; }
    if (model) n.model = model;
    if (modelId) n.model_id = modelId;
    n.prompt = res.prompt;
    n.dispatch_args = res.dispatch_args;
    if (res.data_policy) n.data_policy = res.data_policy;
  });
  if (rc !== 0) return { rc, jobId };
  for (const file of res.messages) { await markDelivered(file, "retry"); }
  const pane = await readTrim(join(jobDir, "herdr_pane"));
  if (pane) {
    const hh = await readTrim(join(jobDir, "herdr_home"));
    errLine(`node dispatch: ${nodeId} runs in herdr pane ${pane}; reach it with HOME=${hh} herdr pane read|send-text ${pane}`);
  }
  return { rc: 0, jobId };
}

export async function nodeDispatch(args: string[]): Promise<number> {
  const [runArg = "", nodeId = "", third = ""] = args;
  if (!runArg || !nodeId || !third) {
    errLine(`usage: ${NODE_DISPATCH_USAGE}`);
    return 2;
  }
  const home = orchHome();
  const runId = await resolveRun(home, runArg);
  if (runId === null) return 1;
  // A limit reached since the last sync pauses the run here, before the job starts.
  await (await import("./limits.ts")).checkLimits(home, runId).catch(() => []);
  const guard = await pauseGuard(home, runId, true);
  if (guard !== 0) return guard;
  const force = args.slice(2).includes("--force");
  const rest = args.slice(2).filter((a) => a !== "--force");
  if (rest.length === 0) {
    errLine(`usage: ${NODE_DISPATCH_USAGE}`);
    return 2;
  }
  // A person dispatches from the repo they work in. Orch's own dispatches (heal, gap and verifier nodes) set ORCH_AUTO_DISPATCH=1
  // and may pass ORCH_DISPATCH_REPO_HINT (node ids): they run in the node's own repo, its relatives' or the run's, never the caller's cwd.
  const expectedState = rest.at(-2) === "--expected-state" ? rest.splice(-2)[1] : undefined;
  const auto = expectedState !== undefined || process.env.ORCH_AUTO_DISPATCH === "1";
  const repo = auto ? process.env.ORCH_DISPATCH_REPO ?? "" : gitToplevel(process.cwd()) ?? "";
  const repoHint = (process.env.ORCH_DISPATCH_REPO_HINT ?? "").split(",").filter(Boolean);
  const { rc, jobId } = await dispatchNodeJob(home, runId, nodeId, rest, { force, repo, repoHint, automatic: auto, expectedState, service: expectedState !== undefined });
  if (rc === 0) process.stdout.write(jobId + "\n");
  return rc;
}

// Target args for a stored node: its profile, else its adapter.
function targetArgs(override: string, profile: string, adapter: string): string[] | null {
  if (override) return ADAPTER_NAMES.includes(override) ? [override] : ["--profile", override];
  if (profile) return ["--profile", profile];
  if (adapter) return [adapter];
  return null;
}

export async function nodeDispatchStored(home: string, runId: string, nodeId: string, prompt: string): Promise<{ rc: number; jobId: string }> {
  const run = await loadRun(home, runId);
  const n = run ? findNode(run, nodeId) : undefined;
  const target = targetArgs("", String(n?.profile ?? ""), String(n?.adapter ?? ""));
  const extra = ((n?.dispatch_args ?? []) as string[]).filter((a) => a !== "");
  return dispatchNodeJob(home, runId, nodeId, [...(target ?? []), prompt, ...extra]);
}

// opencode resumes only a real `ses_` session id (adapterOpencode ignores any other value and starts a new session).
const resumeOk = (adapter: string, session: string) =>
  ["claude", "copilot", "freehand"].includes(adapter) || (adapter === "opencode" && session.startsWith("ses")) || (adapter === "cursor-agent" && session.startsWith("cursor:"));

// The session id a retry resumes: the job's own `session` (claude, copilot, cursor), and for opencode the `ses_` id the owner bind found.
export function resumeSessionOf(n: Record<string, any>, adapter: string): string {
  const own = String(n.session ?? "");
  if (adapter === "freehand") { return freehandSession(n.session); }
  if (adapter !== "opencode") return own;
  const owner = String(n.owner_id ?? "");
  if (owner.startsWith("ses_") && (n.owner_kind ?? "session") === "session") return owner;
  return own;
}

// Every node prompt names the absolute handoff path. Expand ORCH_NODE_OUT before checking for an existing footer, so retries do not duplicate it.
export function withHandoffFooter(prompt: string, outDir: string, runId: string, nodeId: string): string {
  const expandedPrompt = expandNodeOut(prompt, outDir);
  const handoff = `${outDir}/handoff.md`;
  const result = `dispatch.ts node result ${runId} ${nodeId}`;
  const instructions: string[] = [];
  if (!expandedPrompt.includes(handoff)) {
    instructions.push(`Handoff: write ${handoff}. agent-spec/ is not the handoff.`);
  }
  if (!expandedPrompt.includes(`${result} --verdict `)) {
    instructions.push(`After the handoff, record: ${result} --verdict full|partial|blocked --summary "<one sentence>" --follow-up "<findings or none>"`);
  }
  if (!instructions.length) { return expandedPrompt; }
  return `${expandedPrompt.trimEnd()}\n\n---\n${instructions.join("\n")}\n`;
}

// A prompt that only points at the node goal gets the goal text appended, so the agent does not need a lookup.
const SEE_GOAL_ONLY = /^\s*see (?:the )?node goal\.?\s*$/i;
export function appendNodeGoal(prompt: string, goal: string): string {
  if (!goal || !SEE_GOAL_ONLY.test(prompt)) return prompt;
  return `${prompt.trim()}\n\n## Your task\n${goal}\n`;
}

export const EARLY_END_MESSAGE = "You ended early. Read your task and handoff notes, continue, and write handoff.md in $ORCH_NODE_OUT before you finish. Do not ask a question: decide and continue. Do not end your turn while a background command you started is still running: wait for it and read its result. Finish the task, then write the handoff and record the result.";
export const MAX_EARLY_END_RESUMES = 2;
export { EARLY_END_ERROR };

function errorSummary(n: Record<string, any>): string {
  const t = n.error ? String(n.error) : ((n.log_tail ?? []) as string[]).join(" | ");
  return t.slice(0, 500);
}

// profile_require: false (after printing the problem) when the profile does not exist.
export async function profileRequire(home: string, name: string): Promise<boolean> {
  const doc = await loadProfilesDoc(home);
  if (doc.profiles?.[name]) {
    const why = usageRefusal(doc, name, "runs");
    if (why === null) return true;
    errLine(why);
    return false;
  }
  const avail = Object.keys((doc as any).profiles ?? {}).sort().join(", ");
  errLine(`profile ${name}: unknown profile. Available: ${avail}`);
  return false;
}

// Automatic intent is explicit. An event actor or a reason string is not a retry policy.
export interface RetryPlan {
  state: string;
  attempt: number;
  status: string;
  scheduled?: boolean;
}

// Only an exact state match can reset a node. An uninterrupted series of same-error
// reschedules can free a watchdog claim, never authorize the stale plan to run.
function retryPlanState(node: RunState["nodes"][number], plan: RetryPlan): "current" | "rescheduled" | "stale" {
  if (node.status !== plan.status || attemptCount(node) !== plan.attempt) { return "stale"; }
  if (nodeStateKey(node) === plan.state) { return "current"; }
  if (node.status !== "error" || !node.next_retry_at || !node.retry_rescheduled_from) { return "stale"; }

  const [serial, first] = String(node.retry_rescheduled_from).split(".");
  const [current, last] = String(node.state_epoch).split(".");
  const revision = Number(plan.state.split(":", 1)[0]!.split(".")[1]);
  if (serial !== current || !Number.isSafeInteger(revision) || !(Number(first) <= revision && revision < Number(last))) { return "stale"; }
  const selected = { state_epoch: `${current}.${revision}`, status: node.status, attempt_count: plan.attempt, job_id: node.job_id };
  return plan.state === nodeStateKey(selected) ? "rescheduled" : "stale";
}

export async function retryDispatch(home: string, runId: string, nodeId: string, override: string, noDispatch: boolean, reason: string, supplied: string, force: boolean, earlyEnd = false, wake = false, plan?: RetryPlan): Promise<{ rc: number; jobId: string; out?: string }> {
  if (plan && force) { return (errLine("node retry: automatic retry takes no --force"), { rc: 2, jobId: "" }); }
  if (!plan && (wake || (earlyEnd && !force))) {
    const snapshot = await loadRun(home, runId);
    const node = snapshot && findNode(snapshot, nodeId);
    if (!node) { return (errLine(`node ${nodeId}: not in this run`), { rc: 2, jobId: "" }); }
    plan = { state: nodeStateKey(node), attempt: attemptCount(node), status: node.status };
  }
  if (process.env.ORCH_LOAD_GATE === "1") {
    const held = await waitForLoad(home);
    if (held) return (errLine(`node retry: ${nodeId} held: ${held}`), { rc: 75, jobId: "" });
  }
  try {
    const body = () => retryDispatchLocked(home, runId, nodeId, override, noDispatch, reason, supplied, force, earlyEnd, wake, plan);
    if (!wake) return await withNodeLock(home, runId, nodeId, body);
    // Lock order: node, then run. The run lock covers the slot check until dispatch has made the reservation
    // visible (job id on the node), so two nodes of one run cannot both take the last slot.
    return await withNodeLock(home, runId, nodeId, async () => {
      // The lock file is per pid, so callers in one process also queue on an in-process chain.
      const key = `${home}\0wake-${runId}`;
      const prev = wakeChains.get(key) ?? Promise.resolve();
      const mine = prev.catch(() => undefined).then(async () => {
        const lock = await acquireLock(home, `wake-${runId}`, WAKE_LOCK_TRIES, NODE_LOCK_SLEEP_MS);
        if (!lock) throw new LockBusyError(`node retry: ${nodeId}: wake deferred: run slot lock busy`);
        try { return await body(); } finally { await lock.release(); }
      });
      wakeChains.set(key, mine);
      try { return await mine; } finally { if (wakeChains.get(key) === mine) wakeChains.delete(key); }
    }, WAKE_LOCK_TRIES);
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    errLine(e.message);
    if (e instanceof LockBusyError) return { rc: WAKE_TRANSIENT_RC, jobId: "" };
    return { rc: 2, jobId: "" };
  }
}

async function retryDispatchLocked(home: string, runId: string, nodeId: string, override: string, noDispatch: boolean, reason: string, supplied: string, force: boolean, earlyEnd: boolean, wake: boolean, plan?: RetryPlan): Promise<{ rc: number; jobId: string; out?: string }> {
  const fail = (m: string) => (errLine(m), { rc: 2, jobId: "" });
  const run = await loadRun(home, runId);
  const n = run ? findNode(run, nodeId) : undefined;
  if (!run || !n) return fail(`node ${nodeId}: not in this run`);
  const transient = (m: string) => (errLine(`node retry: ${nodeId}: wake deferred: ${m}`), { rc: WAKE_TRANSIENT_RC, jobId: "" });
  const refuseLiveJob = (live: string) => fail(`node retry: ${nodeId} already has live job ${live}; pass --force to stop it and start another`);
  // The repo of the attempt being retried, read before the attempt is archived (its job id leaves the node then).
  const retryRepo = (await resolveNodeRepo(home, runId, run, nodeId)).repo;
  if (!force) {
    const blocked = tempHoldBlock(n) ?? previousJobBlock(home, n);
    if (blocked && earlyEnd) { return transient(blocked); }
    if (!wake && blocked === `previous job ${n.job_id} is still running`) { return refuseLiveJob(n.job_id); }
    if (blocked) { return fail(`node retry: ${nodeId}: ${blocked}`); }
  }
  if (plan && retryPlanState(n, plan) === "stale") {
    return fail(`node retry: ${nodeId}: stale automatic retry`);
  }
  const retryable = earlyEnd ? ["done", "error", "skipped", "stopped"] : ["error", "skipped", "stopped"];
  if (!retryable.includes(n.status)) return fail(`node retry: ${nodeId} is ${n.status}, not error or skipped`);
  if (wake && (force || override || noDispatch || !earlyEnd)) {
    return fail("node retry: --wake needs --early-end and takes no --force, profile or --no-dispatch");
  }
  const live = await nodeLiveJob(home, runId, nodeId);
  if (live) {
    // An early-end resume that meets its still-live predecessor is transient: the watchdog frees its claim and retries after the job exits.
    if (!force && earlyEnd) return transient(`job ${live} still live`);
    if (!force) { return refuseLiveJob(live); }
    // The old process tree must be gone first: the new job never shares a pane or a process with it.
    const { stopKillJob } = await import("./pause.ts");
    await stopKillJob(home, live);
    if ((await nodeLiveJob(home, runId, nodeId)) === live) return fail(`node retry: could not stop the old job ${live} of ${nodeId}`);
  }
  const resumesSoFar = Number(n.resumes ?? 0);
  if (earlyEnd && resumesSoFar >= MAX_EARLY_END_RESUMES && !force) {
    return fail(`node retry: ${nodeId} was already resumed ${resumesSoFar} times after an early end (max ${MAX_EARLY_END_RESUMES}); pass --force`);
  }
  const prompt = String(n.prompt ?? "");
  const doc = await loadProfilesDoc(home);
  const harnessOf = (p: string) => (doc.profiles?.[p] ? effectiveHarness(doc, doc.profiles[p]) : "");
  let profile = String(n.profile ?? "");
  let adapter = String(n.adapter ?? "");
  const oldProfile = profile;
  let oldAdapter = adapter;
  if (!oldAdapter && oldProfile) oldAdapter = harnessOf(oldProfile);
  const prevSession = oldAdapter === "freehand" ? await capturedFreehandSession(home, n) : resumeSessionOf(n, oldAdapter);
  if (override) {
    if (ADAPTER_NAMES.includes(override)) {
      profile = "";
      adapter = override;
    } else {
      profile = override;
      adapter = "";
      if (!(await profileRequire(home, profile))) return { rc: 2, jobId: "" };
    }
  }
  if (!plan && !noDispatch && profile && !force) {
    const why = breakerRefusal(run, await loadRunEvents(home, runId), profile, Date.now());
    if (why) return fail(`node retry: ${nodeId}: ${why}`);
  }
  let target = adapter;
  if (profile && (!target || target === "freehand")) { target = harnessOf(profile) || target; }
  const extra = ((n.dispatch_args ?? []) as string[]).filter((a) => a !== "");
  const explicit = target === "freehand" && explicitFreehandResume(extra);
  const requestedSession = target === "freehand" && process.env.ORCH_RESUME_SESSION;
  const retrySession = requestedSession || (target === oldAdapter ? prevSession : "");
  const summary = errorSummary(n);
  let mode = "";
  let resume = "";
  let dispatchPrompt = prompt;
  // opencode shells do not see ORCH_NODE_OUT, so every retry message names the folder itself.
  const outDir = await nodeOutDir(home, runId, nodeId, run);
  const literalOut = (t: string) => expandNodeOut(t, outDir);
  if (!noDispatch && (prompt || supplied) && (explicit || (retrySession && resumeOk(target, retrySession)))) {
    mode = "resumed";
    resume = explicit ? "" : retrySession;
    const continuation = supplied || (earlyEnd ? EARLY_END_MESSAGE : "") || `The previous attempt stopped with: ${summary || "unknown error"}.\nContinue the same task from where you left off; check $ORCH_NODE_OUT for any partial handoff or notes from the previous attempt.\n`;
    dispatchPrompt = literalOut(continuation);
  } else if (!noDispatch && prompt) {
    mode = "restarted";
    let original = prompt;
    if (prompt.startsWith("@")) {
      const f = Bun.file(prompt.slice(1));
      if (!(await f.exists())) {
        errLine(`resolve_prompt: prompt file not found: ${prompt.slice(1)}`);
        return { rc: 1, jobId: "" };
      }
      original = await f.text();
    }
    dispatchPrompt = literalOut(earlyEnd
      ? `${supplied || EARLY_END_MESSAGE}\nThe previous attempt on ${oldProfile || "unknown profile"} ended without a handoff. Partial work may already exist in the repo and in $ORCH_NODE_OUT.\n\n${withHandoffFooter(original, outDir, runId, nodeId)}\n`
      : `Previous attempt on ${oldProfile || "unknown profile"} failed with: ${summary || "unknown error"}.\nPartial work may already exist in the repo and in $ORCH_NODE_OUT. Inspect before changing files and continue carefully.\n\n${withHandoffFooter(original, outDir, runId, nodeId)}\n`);
  }
  if (wake && mode !== "resumed") return fail(`node retry: ${nodeId}: no resumable session; a missed wake never restarts`);
  const target2 = targetArgs(override, profile, adapter);
  if (plan && (!target2 || !mode)) { return fail(`node retry: ${nodeId}: missing retry target or prompt`); }
  let waitingState = "";
  const reset = await mutateRunOnce(home, runId, async (r, ctx) => {
    const x = findNode(r, nodeId);
    const state = x && plan ? retryPlanState(x, plan) : undefined;
    if (!x || (state !== "rescheduled" && nodeStateKey(x) !== nodeStateKey(n))) {
      throw new OpError(`node retry: ${nodeId}: attempt changed`);
    }
    if (!force && (x.temp_hold || (x.hold && !noDispatch))) { throw new OpError(`node retry: ${nodeId} is held`); }
    if (plan) {
      const refuse = (why: string): never => { throw new OpError(`node retry: ${nodeId}: ${why}`); };
      const defer = (why: string): never => { throw new TransientRefusal(`node retry: ${nodeId}: retry deferred: ${why}`); };
      if (state === "stale" || x.error !== n.error || x.prompt !== n.prompt || x.profile !== n.profile || x.adapter !== n.adapter || x.session !== n.session || x.out_dir !== n.out_dir) {
        refuse("stale automatic retry");
      }
      if (serviceStartBlocked(r as unknown as PauseRun, process.env[SERVICE_START_ENV] === "1")) { throw new OpError(`node retry: ${nodeId}: automation is off or paused for this run`); }
        if (r.status !== "running" || r.paused || r.stopped || x.hold || x.temp_hold || x.needs_user?.trim() || x.limit_reached) {
        refuse("held, paused or over its limit");
      }
      if (x.status !== "error" && !(earlyEnd && !wake && x.status === "done" && !x.forced_done)) { refuse("not retryable"); }
      if (earlyEnd) {
        if (x.status === "error" && x.error !== EARLY_END_ERROR) { refuse("not an early-end error"); }
        if (Number(x.resumes ?? 0) !== resumesSoFar || resumesSoFar >= MAX_EARLY_END_RESUMES) { refuse("resume limit reached or changed"); }
        // Sync may have written a transcript placeholder. It is not the worker's handoff.
        const handoff = join(outDir, "handoff.md");
        if (!handoffProblem(handoff, x) && !readFileSync(handoff, "utf8").startsWith("# Generated handoff")) {
          refuse("handoff already present");
        }
      }
      if (state === "current" && (plan.scheduled || wake || x.next_retry_at) && !retryDue(x, Math.floor(Date.now() / 1000))) {
        defer("retry not scheduled or not due");
      }
      const settings = await loadProfilesDoc(home);
      const max = maxAttemptsOf(settings);
      if (max === null || !attemptsAllow(max, x)) { refuse("no attempts left (settings.max_attempts)"); }
      const blocked = await freehandAutoBlock(home, x);
      if (blocked) { refuse(blocked); }
      if (state === "rescheduled") { defer("same error rescheduled"); }
      if (slotsFree(settings, r, { profile }) <= 0) { defer("no free slot (run or profile cap)"); }
      const tripped = profile && breakerRefusal(r, await loadRunEvents(home, runId), profile, Date.now());
      if (tripped) { defer(tripped); }
      const busy = previousJobBlock(home, x) || await nodeLiveJob(home, runId, nodeId);
      if (busy) { defer(`previous job still live: ${busy}`); }
    }
    const now = ctx.now;
    if (oldAdapter === "freehand") { x.session = prevSession || null; }
    archiveAttempt(x, reason, mode, resume);
    if (earlyEnd) {
      x.resumes = Number(x.resumes ?? 0) + 1;
      x.unverified = null;
      ev(ctx, "resumed", nodeId, String(x.status ?? ""), "waiting", `early end, ${mode === "resumed" ? `resumed session ${resume}` : "restarted (no resumable session)"}, ${x.resumes} of ${MAX_EARLY_END_RESUMES}`);
    }
    // Keep the repo of the archived attempt on the node: its job id is cleared here, and any later dispatch needs it.
    if (retryRepo && !x.repo) x.repo = retryRepo;
    delete x.retry_rescheduled_from;
    x.state_epoch = nextNodeEpoch(x);
    Object.assign(x, { status: "waiting", job_id: null, adapter: adapter || null, profile: profile || null, session: null, started: null, finished: null, error: null, log_tail: [], cost: null, actual_model: null, updated: now, next_retry_at: null, result: null, result_reason: null, handoff_reason: null, unverified: null, reviewed: null, reviewed_at: null, reviewed_reason: null });
    waitingState = nodeStateKey(x);
    ev(ctx, "retry", nodeId, "", "waiting", "");
    if (r.finished != null && r.status !== "covered") {
      r.status = "running";
      r.finished = null;
    }
    if ((noDispatch || !prompt) && prompt) x.prompt = prompt;
  });
  if (reset !== 0) { return { rc: reset, jobId: "" }; }
  if (noDispatch || (!prompt && !supplied)) return { rc: 0, jobId: "", out: `waiting: ${nodeId}\n` };
  if (!target2) return fail(`node retry: ${nodeId} has no profile or adapter; pass --profile or an adapter`);
  return dispatchNodeJob(home, runId, nodeId, [...target2, dispatchPrompt, ...extra], {
    force, resume, locked: true, expectedState: waitingState, expectedAttempt: attemptCount(n) + 1, storedPrompt: prompt, automatic: !!plan,
    ...(retryRepo ? { repo: retryRepo } : {}),
  });
}

export async function nodeRetry(args: string[]): Promise<number> {
  const [runArg = "", nodeId = ""] = args;
  if (!runArg || !nodeId) {
    errLine(`usage: ${NODE_RETRY_USAGE}`);
    return 2;
  }
  const home = orchHome();
  const runId = await resolveRun(home, runArg);
  if (runId === null) return 1;
  let override = "";
  let noDispatch = false;
  let force = false;
  let earlyEnd = false;
  let wake = false;
  let auto = false;
  let expectedAttempt: string | undefined;
  let expectedStatus: string | undefined;
  let expectedState: string | undefined;
  let prompt = "";
  const rest = args.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--profile") override = rest[++i] ?? "";
    else if (a === "--no-dispatch") noDispatch = true;
    else if (a === "--force") force = true;
    else if (a === "--early-end") earlyEnd = true;
    else if (a === "--wake") wake = true;
    else if (a === "--auto") auto = true;
    else if (a === "--expected-attempt") expectedAttempt = rest[++i] ?? "";
    else if (a === "--expected-state") expectedState = rest[++i] ?? "";
    else if (a === "--expected-status") expectedStatus = rest[++i] ?? "";
    else if (a.startsWith("--")) {
      errLine(`node retry: unknown argument ${a}\n  usage: ${NODE_RETRY_USAGE}`);
      return 2;
    } else if (!override && ADAPTER_NAMES.includes(a)) override = a;
    else if (!prompt) prompt = a;
    else {
      errLine(`node retry: pass at most one prompt\n  usage: ${NODE_RETRY_USAGE}`);
      return 2;
    }
  }
  const run = await loadRun(home, runId);
  if (!run) return (errLine(`run ${runId}: unknown run`), 2);
  const node = findNode(run, nodeId);
  if (!node) return (errLine(`node ${nodeId}: not in this run`), 2);
  let plan: RetryPlan | undefined;
  if (auto || expectedState !== undefined || expectedAttempt !== undefined || expectedStatus !== undefined) {
    if (!auto || !expectedState || force || noDispatch || !/^\d+$/.test(expectedAttempt ?? "") || !Number.isSafeInteger(Number(expectedAttempt)) ||
        (expectedStatus !== "error" && !(earlyEnd && !wake && expectedStatus === "done"))) {
      return (errLine(`node retry: invalid automatic retry plan\n  usage: ${NODE_RETRY_USAGE}`), 2);
    }
    plan = { state: expectedState, attempt: Number(expectedAttempt), status: expectedStatus };
  } else if (earlyEnd && !force) {
    plan = { state: nodeStateKey(node), attempt: attemptCount(node), status: node.status };
  }
  const reason = earlyEnd ? "early end, resumed" : auto ? "auto retry" : "manual retry";
  const res = await retryDispatch(home, runId, nodeId, override, noDispatch, reason, prompt, force, earlyEnd, wake, plan);
  if (res.out) process.stdout.write(res.out);
  if (res.rc === 0 && res.jobId) process.stdout.write(res.jobId + "\n");
  return res.rc;
}

export async function runFinish(args: string[]): Promise<number> {
  const [runArg = ""] = args;
  if (!runArg) return (errLine(`usage: ${RUN_FINISH_USAGE}`), 2);
  let status = "";
  let force = false;
  let noGate = false;
  let coverStopped = false;
  let reason = "";
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--status") status = rest[++i] ?? "";
    else if (rest[i] === "--force") force = true;
    else if (rest[i] === "--no-gate") noGate = true;
    else if (rest[i] === "--cover-stopped") coverStopped = true;
    else if (rest[i] === "--reason") {
      reason = rest[i + 1] ?? "";
      if (reason === "" || reason.startsWith("--")) return (errLine(`run finish: --reason expects a text, not a flag\n  usage: ${RUN_FINISH_USAGE}`), 2);
      i++;
    }
    else return (errLine(`run finish: unknown argument ${rest[i]}`), 2);
  }
  if ((force || coverStopped) && !reason) return (errLine(`run finish: --force and --cover-stopped need --reason "<why>"\n  usage: ${RUN_FINISH_USAGE}`), 2);
  const home = orchHome();
  const runId = await resolveRun(home, runArg);
  if (runId === null) return 1;
  // --cover-stopped: a stopped or errored node whose work is done elsewhere counts as handled (status covered), so the run counter reads N/N.
  if (coverStopped) {
    const rcCover = await mutateRun(home, runId, (run, ctx) => {
      for (const n of run.nodes) {
        if (n.status !== "stopped" && n.status !== "error") continue;
        const prev = String(n.status);
        Object.assign(n, { status: "covered", covered_note: reason, finished: n.finished ?? ctx.now });
        ev(ctx, "status", n.id, prev, "covered", `run finish --cover-stopped: ${reason}`);
      }
    });
    if (rcCover !== 0) return rcCover;
  }
  const pre = await loadRun(home, runId);
  if (!pre) return (errLine(`run ${runId}: unknown run`), 2);
  // The closure gate holds even with --force (only --no-gate, used by the UI's Mark done, skips it): a run never becomes done while work is open.
  const closing = status === "" ? !pre.nodes.some((n) => n.status === "error") : status === "done";
  if (closing && !noGate && pre.status !== "covered") {
    const open = closureProblems(pre);
    if (open.length > 0) return (errLine(`run finish refused: ${open.join("; ")}\n  fix: dispatch.ts run advance ${runId}, or skip each node with a reason: dispatch.ts node update ${runId} <node> skipped --force --reason "<why>"`), 1);
  }
  if (!force && status !== "cancelled") {
    const { verifyRun, formatFailures } = await import("./verify.ts");
    const fails = await verifyRun(home, runId, pre);
    if (fails.length > 0) {
      errLine(`run finish refused: ${fails.length} verify failure(s)\n${formatFailures(fails)}fix them, or: dispatch.ts run finish ${runId} --force --reason "<why>"`);
      return 1;
    }
  }
  let final = "";
  const rc = await mutateRun(home, runId, (run, ctx) => {
    final = status || (run.nodes.some((n) => n.status === "error") ? "error" : "done");
    if (!RUN_STATUSES.includes(final)) throw new OpError(`run finish: status must be one of: ${RUN_STATUSES.join(" ")}`);
    if (run.status !== "covered") run.status = final;
    run.finished = ctx.now;
    if (force) run.force_finish_reason = reason;
    ev(ctx, "run", "", "", final, force ? `forced: ${reason}` : "");
  });
  if (rc !== 0) return rc;
  {
    const apm = await import("../apm.ts");
    const fr: any = await loadRun(home, runId);
    if (fr?.apm && !fr.apm.ended) {
      const done = await mutateRun(home, runId, (r: any) => { if (r.apm?.ended) return; r.apm.ended = true; });
      if (done === 0) await apm.flushPending(process.env, [{ op: "orch.run", p: fr.apm, endMs: Date.now(), outcome: final === "done" ? "ok" : final === "cancelled" ? "cancelled" : "error" }]);
    }
  }
  learningAfterFinish(home, true);
  if (final === "done" || pre.status === "covered") await (await import("./retro.ts")).retroAfterDone(home, runId);
  process.stdout.write((pre.status === "covered" ? "covered" : final) + "\n");
  return 0;
}
