// Run retro: a deterministic review of one run, built only from its files (state.json, events.jsonl,
// requirements.json, the rollout queue). No LLM and no clock reads: the caller passes `now`, so tests use a
// fixed clock. `renderRetroMd` turns the data into retro.md; the optional "What to change next run"
// section comes from a retro-writer job and is appended when its file exists.

import { nodeTimelines, quickDeaths, QUICK_DEATH_SECS, type TimelineEvent } from "./quick-deaths.ts";
import { detectionSection, renderDetectionMd, type DetectionSection } from "./detection.ts";

export { QUICK_DEATH_SECS };
export const RETRO_IDLE_MIN_SECS = 120;

const TERMINAL = new Set(["done", "covered", "skipped", "stopped", "cancelled"]);
const BUSY = new Set(["running", "starting"]);
const REQ_CLOSED = new Set(["done", "waived", "superseded"]);
const VERIFY_ID = /^verify-(R\d+)(?:-(\d+))?$/;

export type RetroEvent = TimelineEvent;
export interface RolloutLine { at: string; text: string }
export interface RetroInput {
  state: any;
  events: RetroEvent[];
  requirements: any[];
  rolloutQueue?: RolloutLine[];
  rolloutDone?: RolloutLine[];
  stored?: { code: string; at: string; label?: string }[];
  lessonCodes?: string[];
  now: string;
}

export type IdleCause = "waiting-input" | "waiting-quota" | "rollout-queue-unrolled" | "supervisor-dead" | "held-no-action" | "watchdog-ack-only" | "no-next-round-queued" | "unknown";
export interface IdleInterval { from: string; to: string; secs: number; cause: IdleCause; open_nodes: string[]; evidence_lines: number[] }
export interface Finding { code: string; rule: string; value: number; severity: number; detail: string | null; evidence: { nodes: string[]; event_lines: number[] }; fix: string }

export interface RetroData {
  run_id: string;
  status: string;
  generated_at: string;
  timeline: {
    started: string | null;
    finished: string | null;
    wall_secs: number;
    paused_secs: number;
    first_node_secs: number | null;
    requirements_done: { id: string; secs: number }[];
    critical_path: { nodes: string[]; secs: number };
  };
  idle: { total_secs: number; pct_of_wall: number; by_cause: Record<string, number>; intervals: IdleInterval[] };
  waste: {
    quick_deaths: { node: string; profile: string | null; secs: number; line: number }[];
    retried: { node: string; retries: number }[];
    covered_gap_nodes: string[];
    duplicates: { label: string; nodes: string[] }[];
    partial_second_round: string[];
    verifier_refusals: { node: string; requirement: string; profile: string | null; same_profile: boolean }[];
    wait_secs: { rollout: number; load_throttle: number; quota: number; input: number };
    wait_events: { rollout: number[]; load_throttle: number[]; quota: number[] };
    false_alarms: number[];
  };
  quality: {
    requirements: { id: string; status: string; first_verify: "pass" | "fail" | "none"; rounds: number }[];
    first_pass_rate: number | null;
    waived: string[];
    superseded: string[];
    rework_rate: number | null;
  };
  cost: {
    total_usd: number | null;
    total_tokens: number | null;
    nodes: { node: string; usd: number | null; tokens: number | null }[];
    unknown_nodes: string[];
    requirements: { id: string; usd: number | null; tokens: number | null }[];
  };
  findings: Finding[];
  detection?: DetectionSection;
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};
const secs = (a: number, b: number): number => Math.max(0, Math.round((b - a) / 1000));
const iso = (t: number): string => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
const verdictOf = (n: any): "pass" | "fail" | "none" => {
  const v = String(n?.result?.verdict ?? "");
  if (/^(pass|full)$/.test(v)) return "pass";
  if (/^(fail|partial|blocked)$/.test(v)) return "fail";
  return "none";
};

// Parse events.jsonl text: one event per line, line numbers kept (1-based) for evidence.
export function parseEvents(text: string): RetroEvent[] {
  const out: RetroEvent[] = [];
  text.split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    try { out.push({ ...JSON.parse(l), line: i + 1 }); } catch { /* a torn line is skipped */ }
  });
  return out;
}

// Rollout queue/done files: every line that holds an ISO date or date-time counts as one entry at that time.
export function parseRolloutLines(text: string): RolloutLine[] {
  const out: RolloutLine[] = [];
  for (const l of text.split("\n")) {
    const m = /(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2}))?Z?)?/.exec(l);
    if (!m) continue;
    const at = `${m[1]}T${m[2] ?? "00:00"}:${m[3] ?? "00"}Z`;
    if (ms(at) !== null) out.push({ at, text: l.trim() });
  }
  return out;
}

function statusAt(list: { t: number; to: string }[], t: number): string | null {
  let s: string | null = null;
  for (const x of list) { if (x.t > t) break; s = x.to; }
  return s;
}

function pauseIntervals(state: any, endMs: number): [number, number][] {
  const out: [number, number][] = [];
  for (const p of state.pauses ?? []) {
    const a = ms(p.from), b = ms(p.to) ?? endMs;
    if (a !== null) out.push([a, b]);
  }
  if (state.paused && ms(state.paused_at) !== null && !out.some(([a]) => a === ms(state.paused_at))) out.push([ms(state.paused_at)!, endMs]);
  return out;
}

function criticalPath(state: any): { nodes: string[]; secs: number } {
  const dur = new Map<string, number>();
  for (const n of state.nodes ?? []) {
    const s = ms(n.started_at ?? n.started), f = ms(n.finished_at ?? n.finished);
    dur.set(n.id, s !== null && f !== null ? Math.max(0, f - s) : 0);
  }
  const parents = new Map<string, string[]>();
  for (const e of state.edges ?? []) {
    if (!Array.isArray(e) || !dur.has(e[0]) || !dur.has(e[1])) continue;
    parents.set(e[1], [...(parents.get(e[1]) ?? []), e[0]]);
  }
  const memo = new Map<string, { len: number; path: string[] }>();
  const visiting = new Set<string>();
  const best = (id: string): { len: number; path: string[] } => {
    const hit = memo.get(id);
    if (hit) return hit;
    if (visiting.has(id)) return { len: 0, path: [] };
    visiting.add(id);
    let top = { len: 0, path: [] as string[] };
    for (const p of parents.get(id) ?? []) {
      const r = best(p);
      if (r.len > top.len) top = r;
    }
    visiting.delete(id);
    const r = { len: top.len + (dur.get(id) ?? 0), path: [...top.path, id] };
    memo.set(id, r);
    return r;
  };
  let top = { len: 0, path: [] as string[] };
  for (const id of dur.keys()) { const r = best(id); if (r.len > top.len) top = r; }
  return { nodes: top.path, secs: Math.round(top.len / 1000) };
}

const RX = {
  quota: /quota|429|rate.?limit|cooling|budget.?out/i,
  rollout: /rollout|roll out|release-train/i,
  throttle: /throttl|load[- ]?(gate|avg|average|high)|machine load/i,
  falseAlarm: /^\s*(auto-)?reap(ed)?:.*finished but alive/i,
  input: /waiting-input|needs you|input/i,
};

export function buildRetro(input: RetroInput): RetroData {
  const { state, events, requirements } = input;
  const nowMs = ms(input.now) ?? 0;
  const startMs = ms(state.started) ?? (events.length ? ms(events[0]!.at) ?? nowMs : nowMs);
  const endMs = ms(state.finished) ?? nowMs;
  const nodes: any[] = state.nodes ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const tl = nodeTimelines(state, events);
  const pauses = pauseIntervals(state, endMs);
  const pausedSecs = pauses.reduce((s, [a, b]) => s + secs(Math.max(a, startMs), Math.min(b, endMs)), 0);
  const inPause = (t: number) => pauses.some(([a, b]) => t >= a && t < b);
  const reqClose = requirements.map((r) => ({ id: r.id, open: ms(r.created) ?? startMs, close: REQ_CLOSED.has(r.status) ? ms(r.updated) ?? endMs : Infinity }));

  // Sweep: the state is constant between change points.
  const points = new Set<number>([startMs, endMs]);
  for (const list of tl.values()) for (const x of list) if (x.t > startMs && x.t < endMs) points.add(x.t);
  for (const [a, b] of pauses) { if (a > startMs && a < endMs) points.add(a); if (b > startMs && b < endMs) points.add(b); }
  for (const r of reqClose) { if (r.open > startMs && r.open < endMs) points.add(r.open); if (r.close > startMs && r.close < endMs) points.add(r.close); }
  const sorted = [...points].sort((a, b) => a - b);
  const raw: [number, number][] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i]!, b = sorted[i + 1]!;
    if (inPause(a)) continue;
    let busy = false, open = false;
    for (const list of tl.values()) {
      const s = statusAt(list, a);
      if (s === null) continue;
      if (BUSY.has(s)) { busy = true; break; }
      if (!TERMINAL.has(s)) open = true;
    }
    if (busy) continue;
    if (!open) open = reqClose.some((r) => r.open <= a && r.close > a);
    if (!open) continue;
    const last = raw[raw.length - 1];
    if (last && last[1] === a) last[1] = b; else raw.push([a, b]);
  }
  const intervals: IdleInterval[] = raw.filter(([a, b]) => secs(a, b) >= RETRO_IDLE_MIN_SECS).map(([a, b]) => {
    const inside = events.filter((e) => { const t = ms(e.at); return t !== null && t >= a && t < b; });
    const openNodes = [...tl.entries()].filter(([, l]) => { const s = statusAt(l, a); return s !== null && !TERMINAL.has(s) && !BUSY.has(s); }).map(([id]) => id);
    return { from: iso(a), to: iso(b), secs: secs(a, b), cause: idleCause(a, b, inside, events, tl, openNodes, input), open_nodes: openNodes.slice(0, 10), evidence_lines: inside.slice(0, 5).map((e) => e.line) };
  });
  const idleTotal = intervals.reduce((s, x) => s + x.secs, 0);
  const wall = secs(startMs, endMs);
  const runSecs = Math.max(1, wall - pausedSecs);
  const byCause: Record<string, number> = {};
  for (const x of intervals) byCause[x.cause] = (byCause[x.cause] ?? 0) + x.secs;

  // Waste.
  const quick: RetroData["waste"]["quick_deaths"] = quickDeaths(state, events, tl).map((q) => ({ node: q.node, profile: q.profile, secs: q.secs, line: q.line }));
  const waitSecs = { rollout: 0, load_throttle: 0, quota: 0, input: 0 };
  for (const list of tl.values()) {
    for (let i = 0; i < list.length; i++) {
      const x = list[i]!, next = list[i + 1];
      const until = next?.t ?? endMs;
      if (/quota/.test(x.to)) waitSecs.quota += secs(x.t, until);
      if (/input|ask/.test(x.to)) waitSecs.input += secs(x.t, until);
      if (/rollout/.test(x.to)) waitSecs.rollout += secs(x.t, until);
      if (/throttl|load/.test(x.to)) waitSecs.load_throttle += secs(x.t, until);
    }
  }
  waitSecs.rollout += byCause["rollout-queue-unrolled"] ?? 0;
  waitSecs.quota += byCause["waiting-quota"] ?? 0;
  waitSecs.input += byCause["waiting-input"] ?? 0;
  const retryCount = new Map<string, number>();
  for (const e of events) if (e.kind === "retry" && e.node) retryCount.set(e.node, (retryCount.get(e.node) ?? 0) + 1);
  const retried = [...retryCount].map(([node, retries]) => ({ node, retries })).sort((a, b) => b.retries - a.retries);
  const coveredGaps = nodes.filter((n) => n.status === "covered" && /^gap-/.test(n.id)).map((n) => n.id);
  const labels = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.status === "covered" || !n.label) continue;
    const k = String(n.label).trim().toLowerCase();
    labels.set(k, [...(labels.get(k) ?? []), n.id]);
  }
  const duplicates = [...labels].filter(([, ids]) => ids.length > 1).map(([label, ids]) => ({ label, nodes: ids }));
  const verifyFor = new Map<string, any[]>();
  for (const n of nodes) {
    const m = VERIFY_ID.exec(n.id);
    if (m) verifyFor.set(m[1]!, [...(verifyFor.get(m[1]!) ?? []), n]);
  }
  for (const list of verifyFor.values()) list.sort((a, b) => (ms(a.created) ?? 0) - (ms(b.created) ?? 0));
  const partialSet = new Set<string>();
  const refusals: RetroData["waste"]["verifier_refusals"] = [];
  for (const r of requirements) {
    const impl = (r.nodes ?? []).map((id: string) => byId.get(id)).filter((n: any) => n && !VERIFY_ID.test(n.id));
    impl.forEach((n: any, i: number) => { if (n.result?.verdict === "partial" && i < impl.length - 1) partialSet.add(n.id); });
    const profiles = new Set(impl.map((n: any) => n.profile).filter(Boolean));
    for (const v of verifyFor.get(r.id) ?? []) if (verdictOf(v) === "fail") refusals.push({ node: v.id, requirement: r.id, profile: v.profile ?? null, same_profile: profiles.has(v.profile) });
  }
  const partialSecond = [...partialSet];
  const lines = (rx: RegExp) => events.filter((e) => rx.test(String(e.note ?? ""))).map((e) => e.line);

  // Quality.
  const reqQuality = requirements.map((r) => {
    const vs = verifyFor.get(r.id) ?? [];
    return { id: String(r.id), status: String(r.status), first_verify: vs.length ? verdictOf(vs[0]) : "none" as const, rounds: Math.max(vs.length, REQ_CLOSED.has(r.status) && r.status === "done" ? 1 : 0) };
  });
  const verified = reqQuality.filter((q) => q.first_verify !== "none");
  const firstPass = verified.length ? verified.filter((q) => q.first_verify === "pass").length / verified.length : null;
  const rework = verified.length ? verified.filter((q) => q.rounds > 1).length / verified.length : null;

  // Cost.
  const usdOf = (n: any): number | null => {
    if (typeof n?.cost?.usd === "number") return n.cost.usd;
    // Backfill: derive usd from session_usage / usage (per-model rows or a total) when cost has none.
    for (const u of [n?.session_usage, n?.usage]) {
      if (typeof u?.usd === "number") return u.usd;
      const ms = Array.isArray(u?.models) ? u.models.filter((m: any) => typeof m?.usd === "number") : [];
      if (ms.length) return ms.reduce((s: number, m: any) => s + m.usd, 0);
    }
    for (const j of [n?.job_usage?.session_usage, n?.job_usage]) {
      if (typeof j?.cost_usd === "number") return j.cost_usd;
      if (typeof j?.usd === "number") return j.usd;
    }
    return null;
  };
  const tokOf = (n: any): number | null => {
    let c = n?.cost ?? n?.usage ?? {};
    const hasTok = (x: any) => typeof x?.input_tokens === "number" || typeof x?.output_tokens === "number";
    if (!hasTok(c)) c = [n?.job_usage?.session_usage, n?.job_usage].find(hasTok) ?? c;
    const cache = (c.cache_read_tokens ?? 0) + (c.cache_creation_tokens ?? 0);
    const t = (c.input_tokens ?? 0) + (c.output_tokens ?? 0) + (c === n?.job_usage ? cache : 0);
    return typeof c.input_tokens === "number" || typeof c.output_tokens === "number" ? t : null;
  };
  const sum = (xs: (number | null)[]) => (xs.some((x) => x !== null) ? xs.reduce<number>((s, x) => s + (x ?? 0), 0) : null);
  const costNodes = nodes.map((n) => ({ node: n.id, usd: usdOf(n), tokens: tokOf(n) })).filter((c) => c.usd !== null || c.tokens !== null);
  const costUnknown = nodes.filter((n) => usdOf(n) === null && tokOf(n) === null).map((n) => n.id as string);
  const costReqs = requirements.map((r) => {
    const ns = [...(r.nodes ?? []).map((id: string) => byId.get(id)), ...(verifyFor.get(r.id) ?? [])].filter(Boolean);
    return { id: String(r.id), usd: sum(ns.map(usdOf)), tokens: sum(ns.map(tokOf)) };
  }).filter((c) => c.usd !== null || c.tokens !== null);

  const firstStart = Math.min(...nodes.map((n) => ms(n.started_at ?? n.started) ?? Infinity));
  const data: RetroData = {
    run_id: String(state.run_id ?? ""),
    status: String(state.status ?? ""),
    generated_at: input.now,
    timeline: {
      started: state.started ?? null,
      finished: state.finished ?? null,
      wall_secs: wall,
      paused_secs: pausedSecs,
      first_node_secs: Number.isFinite(firstStart) ? secs(startMs, firstStart) : null,
      requirements_done: requirements.filter((r) => r.status === "done" && ms(r.updated) !== null).map((r) => ({ id: String(r.id), secs: secs(startMs, ms(r.updated)!) })),
      critical_path: criticalPath(state),
    },
    idle: { total_secs: idleTotal, pct_of_wall: Math.round((idleTotal / runSecs) * 1000) / 10, by_cause: byCause, intervals },
    waste: {
      quick_deaths: quick,
      retried,
      covered_gap_nodes: coveredGaps,
      duplicates,
      partial_second_round: partialSecond,
      verifier_refusals: refusals,
      wait_secs: waitSecs,
      wait_events: { rollout: lines(RX.rollout), load_throttle: lines(RX.throttle), quota: lines(RX.quota) },
      false_alarms: lines(RX.falseAlarm),
    },
    quality: {
      requirements: reqQuality,
      first_pass_rate: firstPass === null ? null : Math.round(firstPass * 100) / 100,
      waived: requirements.filter((r) => r.status === "waived").map((r) => String(r.id)),
      superseded: requirements.filter((r) => r.status === "superseded").map((r) => String(r.id)),
      rework_rate: rework === null ? null : Math.round(rework * 100) / 100,
    },
    cost: { total_usd: sum(costNodes.map((c) => c.usd)), total_tokens: sum(costNodes.map((c) => c.tokens)), nodes: costNodes, unknown_nodes: costUnknown, requirements: costReqs },
    findings: [],
  };
  data.findings = findingsFor(data, nodes.length);
  if (input.stored) data.detection = detectionSection(input.stored as any, state.finished ?? null, input.lessonCodes ?? []);
  return data;
}

function idleCause(a: number, b: number, inside: RetroEvent[], all: RetroEvent[], tl: Map<string, { t: number; to: string }[]>, openNodes: string[], input: RetroInput): IdleCause {
  // An ask with no later word to or from that node before the gap starts.
  const asked = all.some((e) => {
    const t = ms(e.at);
    if (e.kind !== "ask" || !e.node || t === null || t >= b) return false;
    const upTo = Math.max(t, a);
    return !all.some((x) => x.node === e.node && x.kind !== "ask" && x.kind !== "health" && (ms(x.at) ?? 0) > t && (ms(x.at) ?? 0) <= upTo);
  });
  if (asked || openNodes.some((id) => /input|ask/.test(statusAt(tl.get(id) ?? [], a) ?? ""))) return "waiting-input";
  // Quota needs structured evidence: a node status, or a status event, naming quota. A note that only
  // mentions the word (a goal text, a message) is ambiguous.
  const quotaStatus = openNodes.some((id) => /quota/.test(statusAt(tl.get(id) ?? [], a) ?? "")) || inside.some((e) => e.kind === "status" && /quota/.test(String(e.to ?? "")));
  if (quotaStatus) return "waiting-quota";
  const quotaNote = inside.some((e) => RX.quota.test(String(e.note ?? "")));
  const queued = (input.rolloutQueue ?? []).filter((x) => (ms(x.at) ?? Infinity) <= a).length;
  const rolled = (input.rolloutDone ?? []).filter((x) => (ms(x.at) ?? Infinity) <= a).length;
  if (queued > rolled) return "rollout-queue-unrolled";
  // supervisor-dead needs proof: a shutdown-pause event with no boot-resume after it.
  const sup = all.filter((e) => /shutdown-pause|boot-resume/.test(String(e.by ?? "")) && (ms(e.at) ?? Infinity) < b);
  const lastSup = sup[sup.length - 1];
  if (lastSup && /shutdown-pause/.test(String(lastSup.by ?? ""))) return "supervisor-dead";
  // The watchdog was alive and held or messaged at the start of the gap: nobody acted on it.
  const watch = (e: RetroEvent) => /watchdog|health|supervisor/.test(String(e.by ?? ""));
  const near = all.filter((e) => watch(e) && Math.abs((ms(e.at) ?? Infinity) - a) < 5 * 60_000 && (ms(e.at) ?? 0) < b);
  const lastBefore = near[near.length - 1];
  if (lastBefore && /held|requirements open|not finished/i.test(String(lastBefore.note ?? ""))) return "held-no-action";
  if (quotaNote) return "unknown";
  if (b - a >= 30 * 60 * 1000 && inside.filter(watch).length < (b - a) / 3_600_000) return "unknown";
  if (inside.length > 0 && inside.every((e) => /watchdog|health|supervisor/.test(String(e.by ?? "")) && /^(health|owner|note|nudge)$/.test(e.kind))) return "watchdog-ack-only";
  return "no-next-round-queued";
}

// The rules table: each rule reads the data, and fires with a value, a severity and evidence.
interface Rule { code: string; rule: string; fix: string; fire: (d: RetroData, nodeCount: number) => { value: number; severity: number; nodes: string[]; lines: number[]; detail?: string } | null }

const top = <T,>(xs: T[], n = 10) => xs.slice(0, n);

export const RETRO_RULES: Rule[] = [
  { code: "T1", rule: "idle time above 10% of wall time", fix: "Turn on the idle autopilot (dispatch.ts run autopilot <run>) and queue the next round before the current round ends.",
    fire: (d) => d.idle.pct_of_wall > 10 ? { value: d.idle.pct_of_wall, severity: d.idle.pct_of_wall, nodes: [], lines: top(d.idle.intervals.flatMap((x) => x.evidence_lines)) } : null },
  { code: "T2", rule: "3 or more nodes died in under 60 s", fix: "Fix the model of the profile that dies at start (check `profile show` and the first job log line) before dispatching more nodes on it.",
    fire: (d) => {
      if (d.waste.quick_deaths.length < 3) return null;
      const by = new Map<string, number>();
      for (const x of d.waste.quick_deaths) by.set(x.profile ?? "unknown", (by.get(x.profile ?? "unknown") ?? 0) + 1);
      const [p, n] = [...by].sort((a, b) => b[1] - a[1])[0]!;
      return { value: d.waste.quick_deaths.length, severity: d.waste.quick_deaths.length * 2, nodes: top([...new Set(d.waste.quick_deaths.map((x) => x.node))]), lines: top(d.waste.quick_deaths.map((x) => x.line)), detail: `most on profile ${p} (${n})` };
    } },
  { code: "T3", rule: "time lost waiting on rollouts", fix: "Keep a single rollout owner: nodes merge and append to the rollout queue, one release node rolls the whole queue out at once.",
    fire: (d) => d.waste.wait_secs.rollout >= 600 ? { value: Math.round(d.waste.wait_secs.rollout / 60), severity: d.waste.wait_secs.rollout / 600, nodes: [], lines: top(d.waste.wait_events.rollout) } : null },
  { code: "T4", rule: "20% or more nodes retried", fix: "Read the first error before a retry and fix the cause (profile, prompt, missing input); cap retries per node.",
    fire: (d, n) => n > 0 && d.waste.retried.length / n >= 0.2 ? { value: d.waste.retried.length, severity: (d.waste.retried.length / n) * 50, nodes: top(d.waste.retried.map((x) => x.node)), lines: [] } : null },
  { code: "T5", rule: "first-attempt verifier pass rate below 70%", fix: "Put the acceptance checks into the node prompt and have the node run them before it reports.",
    fire: (d) => d.quality.first_pass_rate !== null && d.quality.first_pass_rate < 0.7 ? { value: d.quality.first_pass_rate, severity: (1 - d.quality.first_pass_rate) * 40, nodes: top(d.quality.requirements.filter((q) => q.first_verify === "fail").map((q) => q.id)), lines: [] } : null },
  { code: "T6", rule: "verifier refused work from its own profile", fix: "Verify with a different profile than the one that implemented the requirement.",
    fire: (d) => { const s = d.waste.verifier_refusals.filter((x) => x.same_profile); return s.length ? { value: s.length, severity: s.length * 1.5, nodes: top(s.map((x) => x.node)), lines: [] } : null; } },
  { code: "T7", rule: "duplicate nodes with the same label", fix: "Check `req list` and the run graph before adding a node; use `node replace` instead of a second copy.",
    fire: (d) => d.waste.duplicates.length ? { value: d.waste.duplicates.length, severity: d.waste.duplicates.length, nodes: top(d.waste.duplicates.flatMap((x) => x.nodes)), lines: [] } : null },
  { code: "T8", rule: "time lost waiting on quota", fix: "Spread nodes across providers and keep a free fallback profile so a quota wait moves work instead of stopping it.",
    fire: (d) => d.waste.wait_secs.quota >= 600 ? { value: Math.round(d.waste.wait_secs.quota / 60), severity: d.waste.wait_secs.quota / 600, nodes: [], lines: top(d.waste.wait_events.quota) } : null },
  { code: "T9", rule: "3 or more 'finished but alive' false alarms", fix: "Have nodes exit right after `node result`; do not leave background commands running after the handoff.",
    fire: (d) => d.waste.false_alarms.length >= 3 ? { value: d.waste.false_alarms.length, severity: d.waste.false_alarms.length / 2, nodes: [], lines: top(d.waste.false_alarms) } : null },
  { code: "T10", rule: "first node started more than 10 minutes after the run", fix: "Dispatch the first wave right after `plan apply`; plan in the run, not before it.",
    fire: (d) => (d.timeline.first_node_secs ?? 0) > 600 ? { value: Math.round(d.timeline.first_node_secs! / 60), severity: d.timeline.first_node_secs! / 600, nodes: [], lines: [] } : null },
  { code: "T11", rule: "5 or more covered gap nodes", fix: "Write smaller requirements and give each verifier finding one gap node; cover a gap node only when its work is done elsewhere.",
    fire: (d) => d.waste.covered_gap_nodes.length >= 5 ? { value: d.waste.covered_gap_nodes.length, severity: d.waste.covered_gap_nodes.length / 3, nodes: top(d.waste.covered_gap_nodes), lines: [] } : null },
  { code: "T12", rule: "idle gaps with no supervisor activity", fix: "Run the dashboard service and the run supervisor (scripts/service.ts install) so a silent run gets nudged.",
    fire: (d) => (d.idle.by_cause["supervisor-dead"] ?? 0) > 0 ? { value: Math.round(d.idle.by_cause["supervisor-dead"]! / 60), severity: d.idle.by_cause["supervisor-dead"]! / 600, nodes: [], lines: [] } : null },
  { code: "T13", rule: "3 or more nodes ended partial and needed a second round", fix: "Split nodes so one round can finish; state what 'full' means in the prompt.",
    fire: (d) => d.waste.partial_second_round.length >= 3 ? { value: d.waste.partial_second_round.length, severity: d.waste.partial_second_round.length / 2, nodes: top(d.waste.partial_second_round), lines: [] } : null },
];

export function findingsFor(d: RetroData, nodeCount: number): Finding[] {
  const out: Finding[] = [];
  for (const r of RETRO_RULES) {
    const hit = r.fire(d, nodeCount);
    if (hit) out.push({ code: r.code, rule: r.rule, value: hit.value, severity: Math.round(hit.severity * 10) / 10, detail: hit.detail ?? null, evidence: { nodes: hit.nodes, event_lines: hit.lines }, fix: r.fix });
  }
  return out.sort((a, b) => b.severity - a.severity || a.code.localeCompare(b.code));
}

const dur = (s: number): string => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : s >= 60 ? `${Math.round(s / 60)}m` : `${s}s`);

export function renderRetroMd(d: RetroData, next: string | null): string {
  const L: string[] = [];
  L.push(`# Retro: ${d.run_id}`, "", `Status ${d.status}. Built ${d.generated_at} from state.json, events.jsonl and requirements.json (no LLM).`, "");
  L.push("## Timeline", "");
  L.push(`- Wall time: ${dur(d.timeline.wall_secs)} (paused ${dur(d.timeline.paused_secs)})`);
  L.push(`- Time to first node: ${d.timeline.first_node_secs === null ? "none started" : dur(d.timeline.first_node_secs)}`);
  L.push(`- Critical path: ${dur(d.timeline.critical_path.secs)} over ${d.timeline.critical_path.nodes.length} node(s): ${d.timeline.critical_path.nodes.join(" > ") || "none"}`);
  L.push(`- Requirements done: ${d.timeline.requirements_done.length}${d.timeline.requirements_done.length ? ` (last at ${dur(Math.max(...d.timeline.requirements_done.map((r) => r.secs)))})` : ""}`, "");
  L.push("## Idle", "", `Idle ${dur(d.idle.total_secs)}, ${d.idle.pct_of_wall}% of running time, in ${d.idle.intervals.length} interval(s) of ${RETRO_IDLE_MIN_SECS} s or more.`, "");
  for (const [c, s] of Object.entries(d.idle.by_cause).sort((a, b) => b[1] - a[1])) L.push(`- ${c}: ${dur(s)}`);
  const longest = [...d.idle.intervals].sort((a, b) => b.secs - a.secs).slice(0, 5);
  if (longest.length) { L.push("", "Longest intervals:", ""); for (const x of longest) L.push(`- ${x.from} to ${x.to} (${dur(x.secs)}): ${x.cause}${x.open_nodes.length ? `, open: ${x.open_nodes.slice(0, 5).join(", ")}` : ""}`); }
  const w = d.waste;
  L.push("", "## Waste", "");
  L.push(`- Nodes that died in under ${QUICK_DEATH_SECS} s: ${w.quick_deaths.length}`);
  L.push(`- Nodes retried: ${w.retried.length} (${w.retried.reduce((s, x) => s + x.retries, 0)} retries)`);
  L.push(`- Covered gap nodes: ${w.covered_gap_nodes.length}`);
  L.push(`- Duplicate labels: ${w.duplicates.length}`);
  L.push(`- Partial nodes that needed a second round: ${w.partial_second_round.length}`);
  L.push(`- Verifier refusals: ${w.verifier_refusals.length} (${w.verifier_refusals.filter((x) => x.same_profile).length} from the same profile)`);
  L.push(`- Waits: rollout ${dur(w.wait_secs.rollout)}, load throttle ${dur(w.wait_secs.load_throttle)}, quota ${dur(w.wait_secs.quota)}, input ${dur(w.wait_secs.input)}`);
  L.push(`- "Finished but alive" false alarms: ${w.false_alarms.length}`, "");
  const q = d.quality;
  L.push("## Quality", "", `- First-attempt verifier pass rate: ${q.first_pass_rate === null ? "n/a" : `${Math.round(q.first_pass_rate * 100)}%`}`, `- Rework rate (more than one verify round): ${q.rework_rate === null ? "n/a" : `${Math.round(q.rework_rate * 100)}%`}`, `- Waived: ${q.waived.join(", ") || "none"}`, `- Superseded: ${q.superseded.join(", ") || "none"}`, "");
  L.push("## Cost", "", `- Total: ${d.cost.total_usd === null ? "unknown" : `$${d.cost.total_usd.toFixed(2)}`}, ${d.cost.total_tokens === null ? "tokens unknown" : `${d.cost.total_tokens.toLocaleString("en-US")} tokens`}`);
  for (const r of [...d.cost.requirements].sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0)).slice(0, 5)) L.push(`- ${r.id}: ${r.usd === null ? "?" : `$${r.usd.toFixed(2)}`}`);
  const costById = new Map(d.cost.nodes.map((c) => [c.node, c]));
  const unk = new Set(d.cost.unknown_nodes);
  const rows = [...d.cost.nodes, ...d.cost.unknown_nodes.map((id) => ({ node: id, usd: null as number | null, tokens: null as number | null }))].sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1));
  if (rows.length) {
    L.push("", "| Node | USD | Tokens |", "| --- | --- | --- |");
    for (const c of rows) L.push(`| ${c.node} | ${c.usd === null ? "unknown" : `$${c.usd.toFixed(2)}`} | ${c.tokens === null ? "unknown" : c.tokens.toLocaleString("en-US")} |`);
    void costById; void unk;
  }
  if (d.cost.unknown_nodes.length) L.push(`- Cost unknown (no usage): ${d.cost.unknown_nodes.length} nodes: ${d.cost.unknown_nodes.join(", ")}`);
  L.push("", "## Findings", "");
  if (!d.findings.length) L.push("No rule fired.");
  for (const f of d.findings) {
    const ev = [f.evidence.nodes.length ? `nodes ${f.evidence.nodes.join(", ")}` : "", f.evidence.event_lines.length ? `events.jsonl lines ${f.evidence.event_lines.join(", ")}` : ""].filter(Boolean).join("; ");
    L.push(`- **${f.code}** ${f.rule} (value ${f.value}${f.detail ? `, ${f.detail}` : ""}). Fix: ${f.fix}${ev ? ` Evidence: ${ev}.` : ""}`);
  }
  if (d.detection) L.push(...renderDetectionMd(d.detection));
  if (next && next.trim()) L.push("", "## What to change next run", "", next.trim());
  return L.join("\n") + "\n";
}
