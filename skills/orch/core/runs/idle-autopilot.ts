// Idle autopilot: a deterministic, code-only step for a run that is `running` with open requirements and no live node.
// classify() sorts every open requirement into a class by data alone; plan() turns the classes into actions.
// No LLM decides anything here. The command (commands/idle-autopilot.ts) runs the actions through dispatch.ts.
//   A needs-implementer: status open, no evidence (or in_progress with every node settled and no failed verifier)
//   B needs-verifier:    implemented, no live verifier -> `req verify --profile <a profile no implementer used>`
//   C needs-fix:         in_progress/verifying, every node settled, last verifier failed -> fix node with the gaps
//   D waiting-input:     a node blocked-user, a pending ask from a linked node, or the requirement marked needs_user
//   waiting-setup:      the requirement needs an owner-only key, login or host prerequisite (src/shared/setup-items.ts)
//     that is not ok yet. No fix round, no needs-user: it resumes by itself when the Setup card turns ok.
//   waiting-quota / waiting-rollout: a partial requirement whose every verifier gap names only quota or only a rollout.
//     waiting-rollout starts one rollout-owner node when rollout-queue.md has unrolled lines; waiting-quota only waits.
// `partial` (and the alias `partly`) is a partial requirement: treated exactly like in_progress.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matchSetupItem } from "../../../../src/shared/setup-items.ts";
import { nodeStateOf, type ProjectionNodeInput } from "./projection.ts";

export type IdleClass = "needs-implementer" | "needs-verifier" | "needs-fix" | "waiting-input" | "waiting-setup" | "waiting-quota" | "waiting-rollout" | "active";

/** Ledger statuses that mean partial work: in_progress plus the `partial` / `partly` aliases. */
export const PARTIAL_STATUSES = ["in_progress", "partial", "partly"];
export const isPartial = (status: string): boolean => PARTIAL_STATUSES.includes(status);

export interface IdleReq {
  id: string;
  text: string;
  status: string;
  nodes?: string[];
  implemented_by?: string[];
  evidence?: Array<{ note?: string }>;
  verifier?: string | null;
  needs_user?: { reason?: string } | string | null;
}

export interface IdleNode {
  id: string;
  status?: string;
  profile?: string;
  started_at?: string | null;
  finished_at?: string | null;
  result?: { verdict?: string; follow_up?: string } | null;
  needs_user?: unknown;
}

export interface Classified {
  id: string;
  cls: IdleClass;
  reason: string;
  /** Group key for A and C: the shared implementer node, else the requirement id. */
  group: string;
  /** C, waiting-quota, waiting-rollout: the verifier gaps text. */
  gaps: string;
  verifier: string;
  /** waiting-setup: the setup item id. */
  setup?: string;
}

export interface AutopilotConfig {
  builderProfile: string;
  verifyProfile: string;
  /** Profiles in a fixed order (name sort) for the deterministic verifier fallback. */
  profiles: string[];
  maxFixNodes: number;
  maxAttempts: number;
  nodeRules: string;
  /** Unrolled lines of runs/<id>/rollout-queue.md (after the last DONE line). */
  rolloutQueue?: string[];
  /** Profile and prompt for a new rollout-owner node. */
  rolloutProfile?: string;
  rolloutPrompt?: string;
}

export type Action =
  | { kind: "verify"; req: string; profile: string }
  | { kind: "fix"; node: string; reqs: string[]; profile: string; prompt: string; attempt: number }
  | { kind: "queue"; node: string; reqs: string[]; reason?: string }
  | { kind: "needs-user"; req: string; reason: string }
  | { kind: "rollout"; node: string; reqs: string[]; profile: string; prompt: string; lines: number }
  | { kind: "message"; text: string; reqs: string[] };

export const ACTIVE_NODE = ["running", "waiting", "dispatching"];
const SETTLED = ["done", "error", "covered", "skipped", "stopped"];
const CLOSED = ["done", "superseded", "waived"];
export const DEFAULT_MAX_FIX_NODES = 4;
export const DEFAULT_MAX_ATTEMPTS = 3;

const ROLLOUT = /\broll(ed|s|ing)?[\s-]?(it\s+|them\s+|this\s+)?out\b|\brollout\b|\bhelm upgrade\b|\brelease[- ]train\b|\bnot (yet )?(deployed|rolled)\b|\bonly queued\b|\brunning (sha|image)\b/i;
export const QUOTA = /\bquota\b|\b429\b|rate[- ]?limit|waiting-quota|\bbudget[- ]out\b|no (model )?budget|out of credits|\bbudget_exceeded\b|credits are spent/i;

/** "rollout" or "quota" when every sentence of the gaps names only that wait (rollout wins a mix of the two), else "". */
export function waitKind(gaps: string): "rollout" | "quota" | "" {
  const parts = gaps.split(/\n+|(?<=[.;])\s+/).map((x) => x.replace(/^[-*\s]+/, "").trim()).filter((x) => x.length > 3);
  if (!parts.length) return "";
  let rollout = false;
  for (const p of parts) {
    if (ROLLOUT.test(p)) rollout = true;
    else if (!QUOTA.test(p)) return "";
  }
  return rollout ? "rollout" : "quota";
}

/** Lines of rollout-queue.md after the last line that says a rollout owner finished (DONE, "rolled out by"). */
export function unrolledLines(text: string): string[] {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  let last = -1;
  lines.forEach((l, i) => { if (/\bDONE\b|\bDONE-AGAIN\b|rolled out by/.test(l)) last = i; });
  return lines.slice(last + 1).filter((l) => !/^#/.test(l));
}

export const isRolloutOwner = (id: string): boolean => /^(release-train|rollout)(-|$)/.test(id);

/** Next rollout-owner id: release-train-r<max+1>. */
export function nextRolloutNode(nodes: IdleNode[]): string {
  const n = Math.max(0, ...nodes.map((x) => /^release-train-r(\d+)$/.exec(x.id)?.[1]).filter(Boolean).map(Number));
  return `release-train-r${n + 1}`;
}

const safe = (s: string): string => s.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40);

/** Nodes that still make progress by themselves: running or dispatching, or waiting and startable (ready, queued, needs-prompt).
 * A waiting node that is held (hold, needs_user) or blocked on unfinished deps does not move without a person or another node, so it is not live. */
export function liveNodes<T extends IdleNode>(nodes: T[], edges: [string, string][] = []): T[] {
  const input = nodes.map((n) => ({ ...(n as object), has_prompt_file: true })) as unknown as ProjectionNodeInput[];
  const run = { nodes: input, edges };
  return nodes.filter((n, i) => {
    if (n.status !== "waiting") return ACTIVE_NODE.includes(String(n.status ?? ""));
    const st = nodeStateOf(run, input[i]!).state;
    return st !== "held" && st !== "blocked";
  });
}

/** Ids of nodes held (hold, needs_user) or blocked on unfinished deps. Autopilot never works around them. */
export function heldNodeIds<T extends IdleNode>(nodes: T[], edges: [string, string][] = []): Set<string> {
  const input = nodes.map((n) => ({ ...(n as object), has_prompt_file: true })) as unknown as ProjectionNodeInput[];
  const run = { nodes: input, edges };
  const out = new Set<string>();
  nodes.forEach((n, i) => {
    if (n.status !== "waiting" && n.status !== "blocked-user") return;
    const st = n.status === "blocked-user" ? "held" : nodeStateOf(run, input[i]!).state;
    if (st === "held" || st === "blocked") out.add(n.id);
  });
  return out;
}

/** The run is idle with open work: running, no node running/waiting/dispatching, and an open requirement. */
export function idleWithOpenWork(run: { status?: string; paused?: boolean; stopped?: boolean; nodes?: IdleNode[]; edges?: [string, string][] }, reqs: IdleReq[]): boolean {
  if (run.status !== "running" || run.paused === true || run.stopped === true) return false;
  if (liveNodes(run.nodes ?? [], run.edges ?? []).length > 0) return false;
  return reqs.some((r) => !CLOSED.includes(r.status));
}

/** The default when run.idle_autopilot is unset: on with a goal file or with any partial requirement. */
export const autopilotDefault = (run: { goal_file?: unknown }, reqs: Array<{ status: string }>): boolean =>
  (typeof run.goal_file === "string" && run.goal_file !== "") || reqs.some((r) => isPartial(r.status));

function section(file: string, whole: boolean): string {
  if (!existsSync(file)) return "";
  const lines = readFileSync(file, "utf8").split("\n");
  const at = lines.findIndex((l) => /^#+\s*(gaps?|missing|fail)/i.test(l));
  if (at < 0) return whole ? lines.join("\n").trim() : "";
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^#+\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

/**
 * The verifier gaps of a failed verifier: out/<verifier>/evidence.md (its Gaps section, else the whole file), then the
 * ledger's last `verifier <id> fail: ...` note, then the Gaps section of its handoff.md, then its result follow-up.
 */
export function verifierGaps(outDir: string, v: IdleNode | undefined, r?: IdleReq): string {
  if (!v) return "";
  const fromEvidence = section(join(outDir, v.id, "evidence.md"), true);
  if (fromEvidence) return fromEvidence.slice(0, 4000);
  const note = [...(r?.evidence ?? [])].reverse().map((e) => String(e.note ?? "")).find((n) => n.startsWith(`verifier ${v.id} fail`) || n.startsWith(`verifier ${v.id} finished`));
  if (note) return note.replace(/^verifier \S+ (fail|finished[^:]*):\s*(gaps:\s*)?/, "").slice(0, 4000);
  const fromHandoff = section(join(outDir, v.id, "handoff.md"), false);
  if (fromHandoff) return fromHandoff.slice(0, 4000);
  const fu = String(v.result?.follow_up ?? "").trim();
  return fu && fu.toLowerCase() !== "none" ? fu.slice(0, 4000) : "";
}

const lastVerifierFailed = (r: IdleReq, v: IdleNode | undefined): boolean => {
  if (v && v.status === "done" && v.result?.verdict !== "full") return true;
  const notes = (r.evidence ?? []).map((e) => String(e.note ?? ""));
  const last = [...notes].reverse().find((n) => /^verifier \S+ (pass|fail|finished)/.test(n));
  return last !== undefined && !/^verifier \S+ pass/.test(last);
};

/** Classes per open requirement. `askFrom` holds node ids with a pending ask; `outDir` is runs/<id>/out. */
/**
 * `setupOk` holds the status of each setup item (true when ok). A requirement whose needs-user reason, blocked node
 * question or verifier gaps name a setup item that is not ok is `waiting-setup`. With no map, nothing is waiting-setup.
 */
export function classify(nodes: IdleNode[], reqs: IdleReq[], askFrom: Set<string>, outDir: string, setupOk?: ReadonlyMap<string, boolean>, heldIds: ReadonlySet<string> = new Set(), unpublished: ReadonlySet<string> = new Set()): Classified[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: Classified[] = [];
  for (const r of reqs) {
    if (CLOSED.includes(r.status)) continue;
    const linked = (r.nodes ?? []).map((id) => byId.get(id)).filter((n): n is IdleNode => n !== undefined);
    const group = (r.implemented_by ?? [])[0] ?? (r.nodes ?? []).find((id) => !id.startsWith("verify-") && !id.startsWith("fix-") && !id.startsWith("gap-")) ?? r.id;
    const base = { id: r.id, group, gaps: "", verifier: String(r.verifier ?? "") };
    const needsUser = r.needs_user ? (typeof r.needs_user === "string" ? r.needs_user : String(r.needs_user.reason ?? "needs user")) : "";
    const blocked = linked.find((n) => n.status === "blocked-user");
    // A held or blocked node of this requirement, linked or not (gap-<req>-*, fix-<group>-*), stops any replacement node.
    const heldNode = [...heldIds].find((id) => (r.nodes ?? []).includes(id) || new RegExp(`(^|-)${r.id}(-|$)`).test(id) || (group !== r.id && id.includes(`-${safe(group)}-`)));
    if (heldNode && !needsUser) {
      out.push({ ...base, cls: "waiting-input", reason: `node ${heldNode} is held or blocked; autopilot does not replace it` });
      continue;
    }
    const asked = linked.find((n) => askFrom.has(n.id));
    const v0 = r.verifier ? byId.get(r.verifier) : undefined;
    const setupText = [needsUser, blocked ? String(blocked.needs_user ?? "") : "", ...linked.map((n) => String(n.result?.follow_up ?? "")), lastVerifierFailed(r, v0) ? verifierGaps(outDir, v0, r) : ""].join("\n");
    const item = setupOk ? matchSetupItem(setupText) : null;
    if (item && setupOk?.get(item.id) !== true && !asked) {
      out.push({ ...base, cls: "waiting-setup", reason: `waits for Setup card ${item.id} (${item.name})`, setup: item.id });
      continue;
    }
    if (needsUser || blocked || asked) {
      out.push({ ...base, cls: "waiting-input", reason: needsUser ? `marked needs-user: ${needsUser}` : blocked ? `node ${blocked.id} is blocked-user` : `node ${asked!.id} has a pending ask` });
      continue;
    }
    const v = r.verifier ? byId.get(r.verifier) : undefined;
    if (linked.some((n) => ACTIVE_NODE.includes(String(n.status ?? ""))) || (v && ACTIVE_NODE.includes(String(v.status ?? "")))) {
      out.push({ ...base, cls: "active", reason: "a linked node is still active" });
      continue;
    }
    if (unpublished.has(r.id)) {
      out.push({ ...base, cls: "active", reason: "awaiting publication of its change; no builder or verifier yet" });
      continue;
    }
    if (r.status === "implemented") {
      out.push({ ...base, cls: "needs-verifier", reason: v ? `verifier ${v.id} is ${v.status}` : "no verifier" });
      continue;
    }
    const settled = linked.every((n) => SETTLED.includes(String(n.status ?? "")));
    if ((isPartial(r.status) || r.status === "verifying") && settled && lastVerifierFailed(r, v)) {
      const gaps = verifierGaps(outDir, v, r) || `verifier ${v?.id ?? "?"} did not pass ${r.id}`;
      const wait = waitKind(gaps);
      if (wait) {
        out.push({ ...base, cls: wait === "rollout" ? "waiting-rollout" : "waiting-quota", reason: `last verifier ${v?.id ?? "?"} gaps wait only on ${wait}`, gaps });
        continue;
      }
      out.push({ ...base, cls: "needs-fix", reason: `last verifier ${v?.id ?? "?"} failed`, gaps });
      continue;
    }
    if (r.status === "verifying" && v?.status === "done" && v.result?.verdict === "full") {
      out.push({ ...base, cls: "active", reason: `verifier ${v.id} passed; run advance closes it` });
      continue;
    }
    const why = r.status === "open" && (r.evidence ?? []).length === 0 ? "open with no evidence" : `${r.status}, every node settled, no failed verifier`;
    out.push({ ...base, cls: "needs-implementer", reason: why });
  }
  return out;
}

/** The verifier profile: the run's verify profile unless an implementer used it, else the next profile by name. Never empty when any profile exists. */
export function verifierProfileFor(r: IdleReq, nodes: IdleNode[], cfg: AutopilotConfig): string {
  const used = new Set((r.implemented_by ?? []).map((id) => nodes.find((n) => n.id === id)?.profile ?? "").filter(Boolean));
  const list = cfg.profiles.length ? cfg.profiles : [cfg.verifyProfile].filter(Boolean);
  if (cfg.verifyProfile && !used.has(cfg.verifyProfile)) return cfg.verifyProfile;
  const start = Math.max(0, list.indexOf(cfg.verifyProfile));
  for (let k = 1; k <= list.length; k++) {
    const p = list[(start + k) % list.length]!;
    if (!used.has(p)) return p;
  }
  return cfg.verifyProfile || list[0] || "";
}

export function fixPrompt(runId: string, node: string, reqs: Array<{ r: IdleReq; c: Classified }>, rules: string): string {
  return [
    rules.trim(),
    `You are fix node ${node} of run ${runId}. Close these requirements in this repository:`,
    ...reqs.map(({ r, c }) => [`- ${r.id}: "${r.text}"`, c.gaps ? `  Verifier gaps:\n${c.gaps.split("\n").map((l) => `    ${l}`).join("\n")}` : `  Status: ${c.reason}`].join("\n")),
    `Prove each one with a test or evidence. Record evidence with: dispatch.ts req evidence ${runId} <req-id> --note "<what>" --test "<cmd>".`,
    `Write handoff.md into $ORCH_NODE_OUT, then record: dispatch.ts node result ${runId} ${node} --verdict full|partial|blocked --summary "<one sentence>". A different node verifies your work.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * The actions for one pass. `attempts` is the fix-round count per requirement (from run.idle_autopilot.attempts),
 * `existing` the node ids already in the run (a fix node with the same id is never added twice).
 */
export function plan(runId: string, nodes: IdleNode[], reqs: IdleReq[], classes: Classified[], attempts: Record<string, number>, cfg: AutopilotConfig): Action[] {
  const actions: Action[] = [];
  const reqById = new Map(reqs.map((r) => [r.id, r]));
  const existing = new Set(nodes.map((n) => n.id));
  for (const c of classes.filter((x) => x.cls === "needs-verifier")) {
    actions.push({ kind: "verify", req: c.id, profile: verifierProfileFor(reqById.get(c.id)!, nodes, cfg) });
  }
  const groups = new Map<string, Array<{ r: IdleReq; c: Classified }>>();
  for (const c of classes.filter((x) => x.cls === "needs-implementer" || x.cls === "needs-fix")) {
    const n = attempts[c.id] ?? 0;
    if (n >= cfg.maxAttempts) {
      actions.push({ kind: "needs-user", req: c.id, reason: `idle autopilot ran ${n} fix rounds and ${c.id} is still ${c.cls}: ${c.reason}` });
      continue;
    }
    groups.set(c.group, [...(groups.get(c.group) ?? []), { r: reqById.get(c.id)!, c }]);
  }
  let started = 0;
  for (const [group, items] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const attempt = Math.max(...items.map((i) => attempts[i.r.id] ?? 0)) + 1;
    const node = `fix-${safe(group)}-a${attempt}`;
    const ids = items.map((i) => i.r.id);
    if (existing.has(node)) continue;
    if (started >= cfg.maxFixNodes) {
      actions.push({ kind: "queue", node, reqs: ids });
      continue;
    }
    started++;
    actions.push({ kind: "fix", node, reqs: ids, profile: cfg.builderProfile, prompt: fixPrompt(runId, node, items, cfg.nodeRules), attempt });
  }
  const rolloutWait = classes.filter((x) => x.cls === "waiting-rollout");
  const owner = nodes.find((n) => isRolloutOwner(n.id) && ACTIVE_NODE.includes(String(n.status ?? "")));
  const queued = cfg.rolloutQueue ?? [];
  if (rolloutWait.length && !owner && queued.length && cfg.rolloutPrompt) {
    const node = nextRolloutNode(nodes);
    if (!existing.has(node)) actions.push({ kind: "rollout", node, reqs: rolloutWait.map((c) => c.id), profile: cfg.rolloutProfile || cfg.builderProfile, prompt: cfg.rolloutPrompt, lines: queued.length });
  }
  const quotaWait = classes.filter((x) => x.cls === "waiting-quota" || (x.cls === "waiting-rollout" && (owner || !queued.length)));
  const waiting = classes.filter((x) => x.cls === "waiting-input");
  const setupWait = classes.filter((x) => x.cls === "waiting-setup");
  const texts = [
    setupWait.length ? `waiting-setup: ${setupWait.map((w) => `${w.id} (Setup card ${w.setup})`).join("; ")}` : "",
    waiting.length ? `waiting-input: ${waiting.map((w) => `${w.id} (${w.reason})`).join("; ")}` : "",
    quotaWait.length ? `waiting: ${quotaWait.map((w) => `${w.id} ${w.cls}${w.cls === "waiting-rollout" ? (owner ? ` (rollout owner ${owner.id} active)` : " (rollout queue empty)") : ""}`).join("; ")}` : "",
  ].filter(Boolean);
  if (texts.length) actions.push({ kind: "message", reqs: [...waiting, ...setupWait, ...quotaWait].map((w) => w.id), text: texts.join(" | ") });
  return actions;
}

/** Gap nodes whose dispatch failed fast (error under 60 s): covered by the requirement's verifier instead of an error. */
export function fastFailedGapNodes(nodes: IdleNode[], reqs: IdleReq[]): Array<{ node: string; by: string }> {
  const out: Array<{ node: string; by: string }> = [];
  for (const n of nodes) {
    if (!n.id.startsWith("gap-R") || n.status !== "error") continue;
    const s = Date.parse(String(n.started_at ?? ""));
    const f = Date.parse(String(n.finished_at ?? ""));
    if (!Number.isFinite(s) || !Number.isFinite(f) || f - s >= 60_000) continue;
    const r = reqs.find((x) => (x.nodes ?? []).includes(n.id));
    const by = r?.verifier && nodes.some((m) => m.id === r.verifier) ? r.verifier : "";
    if (by) out.push({ node: n.id, by });
  }
  return out;
}

/**
 * Actions whose profile is tripped by the profile breaker (runs/profile-breaker.ts), or a fix or rollout with no
 * profile left, become queue actions: the autopilot never dispatches onto a profile whose nodes keep dying.
 */
export function skipTripped(actions: Action[], tripped: ReadonlySet<string>): Action[] {
  return actions.map((a): Action => {
    if (a.kind !== "verify" && a.kind !== "fix" && a.kind !== "rollout") return a;
    if (a.profile && !tripped.has(a.profile)) return a;
    if (!a.profile && a.kind === "verify") return a;
    const reason = a.profile ? `profile ${a.profile} is tripped by the profile breaker` : "every builder profile is tripped by the profile breaker";
    return a.kind === "verify" ? { kind: "queue", node: `verify-${a.req}`, reqs: [a.req], reason } : { kind: "queue", node: a.node, reqs: a.reqs, reason };
  });
}

/** Signature of a plan, for logging and duplicate checks. */
export const planSignature = (actions: Action[]): string =>
  actions.map((a) => (a.kind === "verify" || a.kind === "needs-user" ? `${a.kind}:${a.req}` : a.kind === "rollout" ? `rollout:${a.node}` : a.kind === "message" ? `message:${a.reqs.join(",")}` : `${a.kind}:${a.node}`)).join("|");
