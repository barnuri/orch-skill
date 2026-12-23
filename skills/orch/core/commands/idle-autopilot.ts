// `run autopilot <run> [--dry-run]`: the idle autopilot pass (runs/idle-autopilot.ts). Classifies every open
// requirement by data and acts with no human or LLM in the loop: B gets `req verify`, A and C get one fix node per
// implementer group (capped by run.max_fix_nodes, the rest queued), D is the only class that sends a message.
// Every action goes to events.jsonl with kind `idle-autopilot`. The watchdog calls it after 2 idle ticks.
import { pendingEntries, refreshMergeEvidence } from "../delivery/merge-gate.ts";
import { loadQueue } from "../delivery/queue.ts";
import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { profileRunnable } from "../adapters/routing.ts";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { orchHome, paths } from "../state/home.ts";
import { loadRun, writeJsonAtomic, type RunState } from "../state/store.ts";
import { loadProfilesDoc } from "../state/settings.ts";
import { acquireLock } from "../state/lock.ts";
import { ev } from "../runs/node.ts";
import { loadTrippedProfiles } from "../runs/profile-breaker.ts";
import { autopilotDefault, skipTripped, classify, DEFAULT_MAX_ATTEMPTS, unrolledLines, DEFAULT_MAX_FIX_NODES, fastFailedGapNodes, idleWithOpenWork, heldNodeIds, plan, planSignature, type Action, type AutopilotConfig, type IdleNode, type IdleReq } from "../runs/idle-autopilot.ts";
import { errLine, mutateRun, resolveRun } from "./node.ts";
import { loadLedger, reqFile } from "./req.ts";
import { readSetupStates } from "../../../../src/server/setup/setup-status.ts";

export const RUN_AUTOPILOT_USAGE = "dispatch.ts run autopilot <run-id> [--dry-run] [--force]";
const BIN = join(import.meta.dir, "..", "..", "scripts", "dispatch.ts");

/** On when the run says so (idle_autopilot false is the kill switch); otherwise on with a goal file or any partial requirement. */
export function autopilotEnabled(run: Record<string, any>, reqs: Array<{ status: string }> = []): boolean {
  if (typeof run.idle_autopilot === "boolean") return run.idle_autopilot;
  return autopilotDefault(run, reqs);
}

/** Profile and prompt of the newest rollout-owner node (release-train-rN), reused for the next one. */
export function rolloutTemplate(home: string, runId: string, run: Record<string, any>): { profile: string; prompt: string } {
  const nodes = ((run.nodes ?? []) as IdleNode[]).filter((n) => /^release-train(-r\d+)?$/.test(n.id));
  const rank = (id: string) => Number(/-r(\d+)$/.exec(id)?.[1] ?? 0);
  const last = nodes.sort((a, b) => rank(b.id) - rank(a.id))[0];
  if (!last) return { profile: "", prompt: "" };
  const file = join(paths.runs(home), runId, "prompts", `${last.id}.md`);
  const prompt = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  return { profile: String(last.profile ?? ""), prompt: prompt ? `${prompt}\n\nYou replace ${last.id} as the single rollout owner. Roll out every line of rollout-queue.md after the last DONE line, append a DONE line, then record your result.` : "" };
}

/**
 * The builder profile for fix and gap nodes: run.builder_profile, settings.builder_profile, the profile most used by
 * the requirement's implementer nodes that finished done, then settings.default_profile. Only an enabled profile with a model
 * that the profile breaker has not tripped counts.
 */
export function builderProfile(run: Record<string, any>, doc: Record<string, any>, implementers: string[] = [], tripped: ReadonlySet<string> = new Set()): string {
  const ok = (p: unknown): p is string => typeof p === "string" && p !== "" && profileRunnable(doc, p) && !tripped.has(p) && typeof doc.profiles?.[p]?.model === "string" && doc.profiles[p].model !== "";
  const settings = doc.settings ?? {};
  if (ok(run.builder_profile)) return run.builder_profile;
  if (ok(settings.builder_profile)) return settings.builder_profile;
  const count = new Map<string, number>();
  const nodes = (run.nodes ?? []) as IdleNode[];
  const pool = implementers.length ? nodes.filter((n) => implementers.includes(n.id)) : nodes.filter((n) => !/^(verify|gap|fix)-/.test(n.id));
  for (const n of pool) if (n.status === "done" && ok(n.profile)) count.set(n.profile!, (count.get(n.profile!) ?? 0) + 1);
  const best = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  if (best) return best;
  return ok(settings.default_profile) ? settings.default_profile : "";
}

/** The dispatch argv of a gap or fix node: always an explicit, valid builder profile. */
export function gapDispatchArgs(runId: string, node: string, profile: string, prompt: string): string[] {
  return ["node", "dispatch", runId, node, "--force", ...(profile ? ["--profile", profile] : []), prompt];
}

export function autopilotConfig(run: Record<string, any>, doc: Record<string, any>, tripped: ReadonlySet<string> = new Set()): AutopilotConfig {
  const profiles = Object.entries<any>(doc.profiles ?? {}).filter(([k, p]) => profileRunnable(doc, k) && !tripped.has(k) && (p.usage ?? ["runs"]).includes("runs")).map(([k]) => k).sort();
  const settings = doc.settings ?? {};
  const rules = [
    `Read ${join(import.meta.dir, "..", "..", "references", "agent-rules.md")} first and follow it (no git commit, merge, rebase, stash, checkout or reset in the shared checkout).`,
    ...((run.rules ?? []) as Array<{ text?: string }>).map((r) => `Run rule: ${String(r.text ?? "")}`),
  ].join("\n");
  const verify = [run.verify_profile, settings.verify_profile].find((p) => typeof p === "string" && profiles.includes(p)) ?? profiles[0] ?? "";
  return {
    builderProfile: builderProfile(run, doc, [], tripped),
    verifyProfile: verify,
    profiles,
    maxFixNodes: Number.isInteger(run.max_fix_nodes) && run.max_fix_nodes > 0 ? run.max_fix_nodes : DEFAULT_MAX_FIX_NODES,
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    nodeRules: rules,
  };
}

/** Node ids with a pending orchestrator ask (inbox/orch kind ask, unanswered). */
export function pendingAskNodes(home: string, runId: string): Set<string> {
  const dir = join(paths.runs(home), runId, "inbox", "orch");
  const from = new Set<string>();
  if (!existsSync(dir)) return from;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    try {
      const m = JSON.parse(readFileSync(join(dir, name), "utf8"));
      const answered = typeof m.answer === "string" ? m.answer !== "" : m.answer != null;
      if (m.kind === "ask" && !answered && (m.answered_at ?? null) === null) from.add(String(m.from ?? ""));
    } catch { /* malformed entry */ }
  }
  return from;
}

async function cli(home: string, args: string[]): Promise<{ rc: number; out: string }> {
  const env = { ...process.env, HARNESS_ORCH_HOME: home, ORCH_AUTO_DISPATCH: "1" };
  const p = Bun.spawn([process.execPath, BIN, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env });
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { rc: await p.exited, out: (o + e).trim() };
}

async function logEvent(home: string, runId: string, note: string, mutate?: (r: RunState) => void): Promise<void> {
  await mutateRun(home, runId, (r, ctx) => {
    mutate?.(r);
    ev(ctx, "idle-autopilot", "", "", "", note);
  });
}

async function markNeedsUser(home: string, runId: string, id: string, reason: string, at: string): Promise<void> {
  const lock = await acquireLock(home, `req-${runId}`, 400, 50);
  if (!lock) return;
  try {
    const l = await loadLedger(home, runId);
    const r = l.requirements.find((x) => x.id === id) as any;
    if (r && !r.needs_user) { r.needs_user = { reason, at }; await writeJsonAtomic(reqFile(home, runId), l); }
  } finally {
    await lock.release();
  }
}

/** ok per setup item. ORCH_SETUP_OK / ORCH_SETUP_MISSING (comma lists) override the probe, for tests. */
export async function setupStatus(home: string): Promise<Map<string, boolean>> {
  const map = new Map<string, boolean>();
  if (process.env.ORCH_SETUP_PROBE !== "0") {
    try {
      for (const s of await readSetupStates(home)) map.set(s.id, s.status === "ok");
    } catch { /* no status: every item counts as not ok */ }
  }
  for (const id of (process.env.ORCH_SETUP_OK ?? "").split(",").filter(Boolean)) map.set(id, true);
  for (const id of (process.env.ORCH_SETUP_MISSING ?? "").split(",").filter(Boolean)) map.set(id, false);
  return map;
}

/** A waiting-setup requirement keeps no autopilot needs-user mark and no spent fix rounds, so it resumes fresh when its card turns ok. */
async function parkForSetup(home: string, runId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const lock = await acquireLock(home, `req-${runId}`, 400, 50);
  if (!lock) return;
  try {
    const l = await loadLedger(home, runId);
    let changed = false;
    for (const r of l.requirements as any[]) {
      if (!ids.includes(r.id) || !r.needs_user) continue;
      const reason = typeof r.needs_user === "string" ? r.needs_user : String(r.needs_user.reason ?? "");
      if (reason.startsWith("idle autopilot ran")) { delete r.needs_user; changed = true; }
    }
    if (changed) await writeJsonAtomic(reqFile(home, runId), l);
  } finally {
    await lock.release();
  }
  await mutateRun(home, runId, (r: any) => {
    const att = r.idle_autopilot_state?.attempts;
    if (att) for (const id of ids) delete att[id];
  });
}

export type MessageDeps = { deliver?: (home: string, runId: string, path: string) => Promise<string>; /** test seam: runs before the last_message mark */ beforeMark?: () => Promise<void> };
export type MessageResult = "sent" | "deduped" | "enqueue-failed" | "queued-despite-error";

/**
 * Tell the coordinator once, in-process, with the steps and order of tellOrchestrator: inboxNew, coordDeliver, appendRunEvent.
 * Acceptance is inboxNew returning the path. last_message is set right after it, so a later delivery or event error never
 * causes a resend; an enqueue error leaves last_message as it was and the next tick retries. Check, enqueue and mark run
 * under one per-run lock, so concurrent identical texts enqueue once. Logs hold no payload.
 */
const msgChain = new Map<string, Promise<unknown>>();
/** Same-process callers queue behind each other (the pid lock is shared by one process); other processes use the file lock. */
export function sendMessage(home: string, runId: string, a: { text: string }, deps: MessageDeps = {}): Promise<MessageResult> {
  const key = `${home}\0${runId}`;
  const next = (msgChain.get(key) ?? Promise.resolve()).catch(() => {}).then(() => sendMessageLocked(home, runId, a, deps));
  msgChain.set(key, next);
  return next;
}

/** Done idle-msg receipts of older generations never match again (the generation moved on): drop them so the dir stays bounded. Reads only inbox/.idem, never the queue. */
function pruneDoneReceipts(home: string, runId: string, keep: string): void {
  const dir = join(paths.runs(home), runId, "inbox", ".idem");
  try {
    for (const n of readdirSync(dir)) {
      if (!n.startsWith("idle-msg-") || n === `${keep}.json`) continue;
      try { if (JSON.parse(readFileSync(join(dir, n), "utf8")).state === "done") unlinkSync(join(dir, n)); } catch { /* keep unreadable or racing entries */ }
    }
  } catch { /* no receipt dir */ }
}

async function sendMessageLocked(home: string, runId: string, a: { text: string }, deps: MessageDeps): Promise<MessageResult> {
  const lock = await acquireLock(home, `idle-msg-${runId}`, 400, 50);
  if (!lock) { await logEvent(home, runId, "message not queued (enqueue error: lock busy); retry next tick"); return "enqueue-failed"; }
  try {
    const cur = (await loadRun(home, runId)) as Record<string, any> | null;
    if (cur?.idle_autopilot_state?.last_message === a.text) return "deduped";
    const inbox = await import("./inbox.ts");
    const idem = `idle-msg-${createHash("sha256").update(`${cur?.idle_autopilot_state?.message_gen ?? 0}\0${a.text}`).digest("hex").slice(0, 32)}`; // bound to the persisted message generation (bumped with last_message in one mutation) and text: a recurring A is a new message even when the same B->A pair repeats, a retry before the mark reuses the receipt; a state with no generation counts as 0
    let path: string;
    try {
      path = await inbox.inboxNew(home, runId, "orch", "watchdog", "tell", a.text, idem);
    } catch (e) {
      await logEvent(home, runId, `message not queued (enqueue error: ${(e as Error)?.name ?? "error"}); retry next tick`);
      return "enqueue-failed";
    }
    try {
      await deps.beforeMark?.();
      await logEvent(home, runId, "message accepted into the coordinator inbox", (r: any) => { (r.idle_autopilot_state ??= {}).last_message = a.text; r.idle_autopilot_state.message_gen = (Number(r.idle_autopilot_state.message_gen) || 0) + 1; });
    } catch (e) {
      // The receipt stays pending: the next tick re-finds this queue entry and retries only the mark.
      return "queued-despite-error";
    }
    await inbox.inboxReceiptDone(home, runId, idem).catch(() => {});
    pruneDoneReceipts(home, runId, idem);
    try {
      const result = await (deps.deliver ?? inbox.coordDeliver)(home, runId, path);
      await inbox.appendRunEvent(home, runId, "message", "", "watchdog", result, a.text);
      return "sent";
    } catch (e) {
      await logEvent(home, runId, `message queued; delivery or event failed after acceptance (${(e as Error)?.name ?? "error"}); not resent`);
      return "queued-despite-error";
    }
  } finally {
    await lock.release();
  }
}

export function describe(a: Action): string {
  switch (a.kind) {
    case "verify": return `verify ${a.req} --profile ${a.profile}`;
    case "fix": return `fix ${a.node} (${a.reqs.join(",")}) --profile ${a.profile} attempt ${a.attempt}`;
    case "queue": return `queue ${a.node} (${a.reqs.join(",")}): ${a.reason ?? "fix-node cap reached"}`;
    case "needs-user": return `needs-user ${a.req}: ${a.reason}`;
    case "rollout": return `rollout ${a.node} (${a.reqs.join(",")}) --profile ${a.profile}: ${a.lines} unrolled queue line(s)`;
    case "message": return `message: ${a.text}`;
  }
}

export async function runAutopilot(args: string[], deps: MessageDeps = {}): Promise<number> {
  const dry = args.includes("--dry-run");
  const force = args.includes("--force");
  const pos = args.filter((a) => !a.startsWith("--"));
  const bad = args.find((a) => a.startsWith("--") && a !== "--dry-run" && a !== "--force");
  if (bad || pos.length !== 1) return (errLine(`usage: ${RUN_AUTOPILOT_USAGE}`), 2);
  const home = orchHome();
  const runId = await resolveRun(home, pos[0]!);
  if (runId === null) return 1;
  const run = (await loadRun(home, runId)) as Record<string, any> | null;
  if (!run) return (errLine(`run ${runId}: unknown run`), 2);
  const doc = (await loadProfilesDoc(home)) as Record<string, any>;
  const reqs = (await loadLedger(home, runId)).requirements as unknown as IdleReq[];
  const nodes = (run.nodes ?? []) as IdleNode[];
  const w = (s: string) => void process.stdout.write(s + "\n");
  if (!autopilotEnabled(run, reqs) && !force && !dry) return (w(`idle-autopilot: off for ${runId} (run set ${runId} idle_autopilot true)`), 0);
  const covers = fastFailedGapNodes(nodes, reqs);
  const idle = idleWithOpenWork(run, reqs);
  const setupOk = await setupStatus(home);
  if (!dry && process.env.ORCH_MERGE_REFRESH !== "0") { try { refreshMergeEvidence(home, { run: runId }); } catch { /* fail closed: entries stay pending */ } }
  const classes = classify(nodes, reqs, pendingAskNodes(home, runId), join(paths.runs(home), runId, "out"), setupOk, heldNodeIds(nodes, (run.edges ?? []) as [string, string][]), unpublishedReqs(home, runId, reqs));
  for (const c of classes) w(`class ${c.id} ${c.cls}: ${c.reason}${c.gaps ? ` | gaps: ${c.gaps.split("\n")[0]!.slice(0, 160)}` : ""}`);
  const state = (run.idle_autopilot_state ?? {}) as { attempts?: Record<string, number>; last_message?: string };
  const tripped = new Set((await loadTrippedProfiles(home, runId, run)).keys());
  for (const p of tripped) w(`profile ${p}: tripped by the profile breaker; skipped`);
  const cfg = autopilotConfig(run, doc, tripped);
  const queueFile = join(paths.runs(home), runId, "rollout-queue.md");
  cfg.rolloutQueue = existsSync(queueFile) ? unrolledLines(readFileSync(queueFile, "utf8")) : [];
  const tpl = rolloutTemplate(home, runId, run);
  cfg.rolloutProfile = tripped.has(tpl.profile) ? "" : tpl.profile;
  cfg.rolloutPrompt = tpl.prompt;
  let actions = idle || force ? plan(runId, nodes, reqs, classes, state.attempts ?? {}, cfg) : [];
  // Each fix node builds with its own group's implementer profile (run or settings builder_profile still win).
  for (const a of actions) {
    if (a.kind !== "fix") continue;
    const group = classes.find((c) => c.id === a.reqs[0])?.group ?? "";
    a.profile = builderProfile(run, doc, nodes.some((n) => n.id === group) ? [group] : [], tripped) || a.profile;
  }
  actions = skipTripped(actions, tripped);
  if (!idle && !force) w(`idle-autopilot: ${runId} is not idle with open work; no action`);
  for (const c of covers) w(`${dry ? "dry-run " : ""}action: cover ${c.node} by ${c.by} (gap dispatch failed in under 60 s)`);
  for (const a of actions) w(`${dry ? "dry-run " : ""}action: ${describe(a)}`);
  if (dry) return 0;
  await parkForSetup(home, runId, classes.filter((c) => c.cls === "waiting-setup").map((c) => c.id));
  for (const c of covers) {
    const r = await cli(home, ["node", "update", runId, c.node, "--status", "covered", "--by", c.by]);
    await logEvent(home, runId, `cover ${c.node} by ${c.by}: gap dispatch failed fast${r.rc ? ` (failed: ${r.out.split("\n").pop()})` : ""}`);
  }
  for (const a of actions) {
    if (a.kind === "verify") {
      const r = await cli(home, ["req", "verify", runId, a.req, "--profile", a.profile]);
      await logEvent(home, runId, `${describe(a)}${r.rc ? ` failed: ${r.out.split("\n").pop()}` : ""}`);
    } else if (a.kind === "fix") {
      const add = await cli(home, ["node", "add", runId, a.node, `Fix ${a.reqs.join(",")}`.slice(0, 120), "--profile", a.profile, "--role", "implementation", "--parallel"]);
      if (add.rc !== 0) { await logEvent(home, runId, `${describe(a)} node add failed: ${add.out.split("\n").pop()}`); continue; }
      for (const id of a.reqs) await cli(home, ["req", "link", runId, id, "--node", a.node]);
      await logEvent(home, runId, describe(a), (r: any) => {
        const st = (r.idle_autopilot_state ??= {});
        const att = (st.attempts ??= {});
        for (const id of a.reqs) att[id] = Math.max(att[id] ?? 0, a.attempt);
      });
      const d = await cli(home, gapDispatchArgs(runId, a.node, a.profile, a.prompt));
      if (d.rc !== 0) await logEvent(home, runId, `dispatch ${a.node} failed: ${d.out.split("\n").pop()}`);
    } else if (a.kind === "rollout") {
      const add = await cli(home, ["node", "add", runId, a.node, "Rollout owner: roll out the queued lines", "--profile", a.profile, "--role", "implementation", "--parallel"]);
      if (add.rc !== 0) { await logEvent(home, runId, `${describe(a)} node add failed: ${add.out.split("\n").pop()}`); continue; }
      for (const id of a.reqs) await cli(home, ["req", "link", runId, id, "--node", a.node]);
      await logEvent(home, runId, describe(a));
      const d = await cli(home, gapDispatchArgs(runId, a.node, a.profile, a.prompt));
      if (d.rc !== 0) await logEvent(home, runId, `dispatch ${a.node} failed: ${d.out.split("\n").pop()}`);
    } else if (a.kind === "queue") {
      await logEvent(home, runId, describe(a));
    } else if (a.kind === "needs-user") {
      await markNeedsUser(home, runId, a.req, a.reason, new Date().toISOString());
      await logEvent(home, runId, describe(a));
    } else if (a.kind === "message") {
      if (state.last_message === a.text) continue;
      await sendMessage(home, runId, a, deps);
    }
  }
  if (actions.length || covers.length) w(`idle-autopilot: ${planSignature(actions) || "covers only"}`);
  return 0;
}

/** Requirement ids whose nodes have a delivery entry still queued or grouped (F29). */
function unpublishedReqs(home: string, runId: string, reqs: IdleReq[]): Set<string> {
  const out = new Set<string>();
  try {
    const pending = new Set(pendingEntries(home, runId).map((e) => e.node));
    for (const r of reqs) if ([...(r.nodes ?? []), ...(r.implemented_by ?? [])].some((n) => pending.has(n))) out.add(r.id);
  } catch { for (const r of reqs) out.add(r.id); } // unreadable queue: fail closed
  return out;
}
