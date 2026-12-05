// Experiment E18: a strong advisor model for the coordinator. The coordinator runs on a cheaper model and asks
// the advisor at two points only: once for the run plan, and once per node to review its handoff.
// Executor nodes never get an advisor.
//   advise plan   <run> [--plan FILE]     goal + plan (FILE, or the run's node list) -> advice text
//   advise review <run> <node>            node goal + handoff.md -> "ACCEPT" or "REDO: <reason>"
//   stats advisor [--json]                E18 on/off: full-verdict share, retries and cost per done node
// Settings (profiles.json `settings.advisor`): enabled (E18, default false), model, coordinator_model, max_output_tokens.
// One small chat call per consult: no tools, capped output. Each call is appended to runs/<run>/advisor.jsonl.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { orchHome, paths } from "../state/home.ts";
import { loadProfilesDoc } from "../state/settings.ts";
import { appendEvents, loadRun } from "../state/store.ts";
import { nowIso } from "../state/clock.ts";
import { nodeOutPath } from "../runs/node-out.ts";
import { nodeUsage } from "../../../../src/shared/run-usage.ts";

export const ADVISE_USAGE = "dispatch.ts advise plan <run> [--plan FILE] | advise review <run> <node>";
export const STATS_ADVISOR_USAGE = "stats advisor [--json]";
export const ADVISOR_MODEL_DEFAULT = "hub/smart-auto-intelligence";
export const ADVISOR_COORDINATOR_MODEL_DEFAULT = "llm-hub/copilot/claude-sonnet-5-5[1m]";
export const ADVISOR_MAX_OUTPUT_DEFAULT = 600;
/** Largest plan or handoff text sent to the advisor; the rest is cut. */
export const ADVISOR_INPUT_CHARS = 12000;

export interface AdvisorSettings { enabled: boolean; model: string; coordinatorModel: string; maxOutput: number }

export function advisorSettingsFrom(doc: { settings?: Record<string, any> }): AdvisorSettings {
  const a = doc.settings?.advisor ?? {};
  const max = Number(a.max_output_tokens);
  return {
    enabled: a.enabled === true || a.enabled === "true",
    model: typeof a.model === "string" && a.model !== "" ? a.model : ADVISOR_MODEL_DEFAULT,
    coordinatorModel: typeof a.coordinator_model === "string" && a.coordinator_model !== "" ? a.coordinator_model : ADVISOR_COORDINATOR_MODEL_DEFAULT,
    maxOutput: Number.isInteger(max) && max >= 50 ? max : ADVISOR_MAX_OUTPUT_DEFAULT,
  };
}

const cut = (s: string): string => (s.length > ADVISOR_INPUT_CHARS ? `${s.slice(0, ADVISOR_INPUT_CHARS)}\n[cut at ${ADVISOR_INPUT_CHARS} chars]` : s);

export function planPrompt(goal: string, plan: string): string {
  return [
    "You advise an orchestrator that splits a goal into a DAG of nodes run by cheaper coding agents.",
    "Review the plan against the goal. Answer in at most 8 short bullets: missing or redundant nodes, wrong dependencies, nodes too large for one agent, and missing verification.",
    "If the plan is fine, answer only: OK.",
    `GOAL:\n${cut(goal)}`,
    `PLAN:\n${cut(plan)}`,
  ].join("\n\n");
}

export function reviewPrompt(goal: string, handoff: string): string {
  return [
    "You review the handoff of one node that a coding agent finished. Decide if it meets the node goal.",
    "Answer on the first line with exactly ACCEPT, or REDO: <one-sentence reason>. Add at most 3 short lines after it.",
    `NODE GOAL:\n${cut(goal)}`,
    `HANDOFF:\n${cut(handoff)}`,
  ].join("\n\n");
}

export function parseVerdict(text: string): { verdict: "accept" | "redo" | "unknown"; reason: string } {
  const first = text.trim().split("\n")[0]?.trim() ?? "";
  if (/^\**ACCEPT\b/i.test(first)) return { verdict: "accept", reason: "" };
  const m = /^\**REDO\b\**\s*:?\s*(.*)$/i.exec(first);
  if (m) return { verdict: "redo", reason: m[1]!.trim() };
  return { verdict: "unknown", reason: first };
}

type Price = { input_usd_per_1m?: number; output_usd_per_1m?: number; cache_read_usd_per_1m?: number };

export function callUsd(usage: { prompt_tokens?: number; completion_tokens?: number; cost?: number } | undefined, price: Price | null): number | null {
  if (typeof usage?.cost === "number") return usage.cost;
  if (!usage || !price?.input_usd_per_1m) return null;
  return ((usage.prompt_tokens ?? 0) * price.input_usd_per_1m + (usage.completion_tokens ?? 0) * (price.output_usd_per_1m ?? 0)) / 1e6;
}

function hubBase(): { url: string; key: string } {
  const url = (process.env.LLM_HUB_URL || "http://127.0.0.1:8888").replace(/\/+$/, "").replace(/\/v1$/, "");
  return { url, key: process.env.LLM_HUB_KEY || "local" };
}

async function hubPrice(model: string): Promise<Price | null> {
  const { url, key } = hubBase();
  try {
    const res = await fetch(`${url}/v1/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
    const body = (await res.json()) as { data?: Array<{ id: string; llm_hub_price?: Price }> };
    return body.data?.find((m) => m.id === model)?.llm_hub_price ?? null;
  } catch {
    return null;
  }
}

export interface AdvisorReply { text: string; input_tokens: number; output_tokens: number; usd: number | null; served_model?: string }

/** One chat completion on the hub: no tools, output capped. Tests replace it through ORCH_ADVISOR_FAKE. */
async function askAdvisor(model: string, prompt: string, maxOutput: number): Promise<AdvisorReply> {
  const fake = process.env.ORCH_ADVISOR_FAKE;
  if (fake !== undefined) return { text: fake, input_tokens: Math.ceil(prompt.length / 4), output_tokens: Math.ceil(fake.length / 4), usd: 0.001 };
  const { url, key } = hubBase();
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, max_tokens: maxOutput, messages: [{ role: "user", content: prompt }] }),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error(`hub answered HTTP ${res.status}`);
  const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } };
  // A smart-auto id (hub/smart-auto-*) is served by a concrete model: price and log that one.
  const served = res.headers.get("x-llm-hub-model") || model;
  return {
    served_model: served,
    text: body.choices?.[0]?.message?.content ?? "",
    input_tokens: body.usage?.prompt_tokens ?? 0,
    output_tokens: body.usage?.completion_tokens ?? 0,
    usd: callUsd(body.usage, await hubPrice(served)),
  };
}

export const advisorLog = (home: string, run: string): string => join(paths.runs(home), run, "advisor.jsonl");
export const advisorModeFile = (home: string, run: string): string => join(paths.runs(home), run, "advisor-mode.json");

/** Records which E18 mode a run runs in. Written by `orchestrator start` and by the first advisor call. */
export function recordAdvisorMode(home: string, run: string, s: AdvisorSettings, coordinatorModel: string): void {
  const f = advisorModeFile(home, run);
  if (existsSync(f)) return;
  writeFileSync(f, JSON.stringify({ e18: s.enabled ? "on" : "off", coordinator_model: coordinatorModel, advisor_model: s.enabled ? s.model : null, at: nowIso() }) + "\n");
}

const err = (s: string, code: number): number => (process.stderr.write(s), code);
const out = (s: string): number => (process.stdout.write(s), 0);

async function consult(home: string, run: string, s: AdvisorSettings, kind: "plan" | "review", node: string | null, prompt: string): Promise<AdvisorReply | null> {
  let reply: AdvisorReply;
  try {
    reply = await askAdvisor(s.model, prompt, s.maxOutput);
  } catch (e) {
    err(`advise: ${(e as Error).message}; continue without the advisor\n`, 1);
    return null;
  }
  const v = kind === "review" ? parseVerdict(reply.text) : null;
  recordAdvisorMode(home, run, s, "unknown");
  appendFileSync(advisorLog(home, run), JSON.stringify({
    at: nowIso(), kind, node, model: s.model, served_model: reply.served_model ?? s.model, verdict: v?.verdict ?? null, reason: v?.reason ?? null,
    input_tokens: reply.input_tokens, output_tokens: reply.output_tokens, usd: reply.usd,
  }) + "\n");
  const note = kind === "plan" ? "advisor plan review" : `advisor review: ${v!.verdict}${v!.reason ? ` (${v!.reason})` : ""}`;
  await appendEvents(home, run, [{ at: nowIso(), kind: "note", node, from: null, to: null, note: note.slice(0, 300), by: "orch" }]).catch(() => undefined);
  return reply;
}

export async function advisePlan(args: string[]): Promise<number> {
  const run = args[0] ?? "";
  if (!run || run.startsWith("--")) return err(`usage: ${ADVISE_USAGE}\n`, 2);
  const home = orchHome();
  const state: any = await loadRun(home, run);
  if (!state) return err(`advise plan: no run ${run}\n`, 1);
  const s = advisorSettingsFrom(await loadProfilesDoc(home));
  if (!s.enabled) return out("advisor off (E18: settings.advisor.enabled is false)\n");
  const i = args.indexOf("--plan");
  let plan: string;
  if (i >= 0) {
    const f = args[i + 1];
    if (!f) return err(`usage: ${ADVISE_USAGE}\n`, 2);
    plan = readFileSync(f, "utf8");
  } else {
    const deps = (id: string) => (state.edges ?? []).filter((e: [string, string]) => e[1] === id).map((e: [string, string]) => e[0]);
    plan = (state.nodes ?? []).map((n: any) => `- ${n.id} [${n.profile ?? "-"}]${deps(n.id).length ? ` after ${deps(n.id).join(",")}` : ""}: ${n.goal ?? n.label ?? ""}`).join("\n");
  }
  const reply = await consult(home, run, s, "plan", null, planPrompt(String(state.goal ?? state.title ?? run), plan));
  return reply ? out(reply.text.trim() + "\n") : 0;
}

export async function adviseReview(args: string[]): Promise<number> {
  const [run, node] = args;
  if (!run || !node) return err(`usage: ${ADVISE_USAGE}\n`, 2);
  const home = orchHome();
  const state: any = await loadRun(home, run);
  if (!state) return err(`advise review: no run ${run}\n`, 1);
  const n = (state.nodes ?? []).find((x: any) => x.id === node);
  if (!n) return err(`advise review: no node ${node} in ${run}\n`, 1);
  const s = advisorSettingsFrom(await loadProfilesDoc(home));
  if (!s.enabled) return out("ACCEPT (advisor off: E18 disabled)\n");
  const hf = join(nodeOutPath(home, run, node, state), "handoff.md");
  const handoff = existsSync(hf) ? readFileSync(hf, "utf8") : (n.result?.summary ?? "(no handoff.md)");
  const reply = await consult(home, run, s, "review", node, reviewPrompt(String(n.goal ?? n.label ?? node), handoff));
  return out(reply ? reply.text.trim() + "\n" : "ACCEPT (advisor unavailable)\n");
}

export interface AdvisorStatsRow {
  mode: "on" | "off";
  runs: number;
  done_nodes: number;
  full_share: number;
  retries_per_done: number;
  node_usd: number;
  advisor_calls: number;
  advisor_usd: number;
  usd_per_done: number;
}

/** Groups runs by E18 mode. A run with advisor calls or an "on" mode file counts as on. */
export function advisorStats(runs: Array<{ mode: "on" | "off"; nodes: any[]; calls: Array<{ usd?: number | null }> }>): AdvisorStatsRow[] {
  return (["on", "off"] as const).map((mode) => {
    const rs = runs.filter((r) => r.mode === mode);
    const nodes = rs.flatMap((r) => r.nodes);
    const done = nodes.filter((n) => n.status === "done");
    const full = done.filter((n) => n.result?.verdict === "full").length;
    const retries = done.reduce((a, n) => a + (Array.isArray(n.attempts) ? n.attempts.length : 0), 0);
    const nodeUsd = nodes.reduce((a, n) => a + (nodeUsage(n).usd ?? 0), 0);
    const calls = rs.flatMap((r) => r.calls);
    const advUsd = calls.reduce((a, c) => a + (typeof c.usd === "number" ? c.usd : 0), 0);
    const r4 = (v: number) => Math.round(v * 10000) / 10000;
    return {
      mode, runs: rs.length, done_nodes: done.length,
      full_share: done.length ? r4(full / done.length) : 0,
      retries_per_done: done.length ? r4(retries / done.length) : 0,
      node_usd: r4(nodeUsd), advisor_calls: calls.length, advisor_usd: r4(advUsd),
      usd_per_done: done.length ? r4((nodeUsd + advUsd) / done.length) : 0,
    };
  });
}

export async function statsAdvisor(args: string[]): Promise<number> {
  const json = args.includes("--json");
  if (args.some((a) => a !== "--json")) return err(`usage: ${STATS_ADVISOR_USAGE}\n`, 2);
  const home = orchHome();
  const ids = (await readdir(paths.runs(home)).catch(() => [] as string[])).filter((n) => existsSync(paths.runState(home, n))).sort();
  const runs: Parameters<typeof advisorStats>[0] = [];
  for (const id of ids) {
    const st = await loadRun(home, id);
    if (!st) continue;
    const log = advisorLog(home, id);
    const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }) : [];
    let mode: "on" | "off" = calls.length > 0 ? "on" : "off";
    const mf = advisorModeFile(home, id);
    if (existsSync(mf)) { try { if (JSON.parse(readFileSync(mf, "utf8")).e18 === "on") mode = "on"; } catch { /* keep */ } }
    runs.push({ mode, nodes: (st as any).nodes ?? [], calls });
  }
  const rows = advisorStats(runs);
  if (json) return out(JSON.stringify(rows, null, 2) + "\n");
  const head = ["E18", "runs", "done", "full%", "retries/done", "node$", "adv calls", "adv$", "$/done"];
  const body = rows.map((r) => [r.mode, String(r.runs), String(r.done_nodes), `${(r.full_share * 100).toFixed(1)}%`, r.retries_per_done.toFixed(2), `$${r.node_usd.toFixed(2)}`, String(r.advisor_calls), `$${r.advisor_usd.toFixed(2)}`, `$${r.usd_per_done.toFixed(3)}`]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i]!.length)));
  const line = (c: string[]) => c.map((v, i) => (i === 0 ? v.padEnd(w[i]!) : v.padStart(w[i]!))).join("  ");
  return out([line(head), ...body.map(line)].join("\n") + "\n");
}
