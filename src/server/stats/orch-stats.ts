import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { OrchStats, OrchStatsRow } from "../../shared/dto/orch-stats";

interface RawNode { id?: string; status?: string; profile?: string | null; adapter?: string | null; model?: string | null; role?: string | null; started?: string | null; finished?: string | null; error?: string | null; report?: { input_tokens?: number | null; output_tokens?: number | null; usd?: number | null } | null; cost?: unknown }
export type StatsGroup = "models" | "harnesses" | "kinds";

const OK = new Set(["done", "covered"]);

/** Failure cause of an errored node, from its error text. */
export function failureCause(error: string | null | undefined): string {
  const e = (error ?? "").toLowerCase();
  if (/quota|rate.?limit|429|credit|usage limit/.test(e)) return "quota";
  if (/timeout|timed out|stall/.test(e)) return "timeout";
  if (/lost|died|crash|exit|killed|signal/.test(e)) return "crashed";
  if (/reject|verify|acceptance|review/.test(e)) return "rejected";
  return "other";
}

export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i] ?? null;
}

interface Acc { key: string; ok: number; fail: number; ms: number[]; okMs: number[]; failures: Record<string, number>; tin: number; tout: number; usd: number; last: string | null }

function add(map: Map<string, Acc>, key: string, n: RawNode, ok: boolean, ms: number | null, finished: string | null): void {
  const a = map.get(key) ?? { key, ok: 0, fail: 0, ms: [], okMs: [], failures: {}, tin: 0, tout: 0, usd: 0, last: null };
  map.set(key, a);
  if (ok) a.ok++; else { a.fail++; const c = failureCause(n.error); a.failures[c] = (a.failures[c] ?? 0) + 1; }
  if (ms !== null) { a.ms.push(ms); if (ok) a.okMs.push(ms); }
  a.tin += n.report?.input_tokens ?? 0; a.tout += n.report?.output_tokens ?? 0; a.usd += n.report?.usd ?? 0;
  if (finished !== null && (a.last === null || finished > a.last)) a.last = finished;
}

function rows(map: Map<string, Acc>): OrchStatsRow[] {
  return [...map.values()].map((a) => {
    const n = a.ok + a.fail;
    const all = [...a.ms].sort((x, y) => x - y);
    const okMs = [...a.okMs].sort((x, y) => x - y);
    return { key: a.key, tasks: n, attempts: n, succeeded: a.ok, prOpened: 0, merged: 0, successRate: n === 0 ? null : a.ok / n, failures: a.failures,
      attemptMs: { median: percentile(all, 0.5), p90: percentile(all, 0.9) }, successMs: { median: percentile(okMs, 0.5), p90: percentile(okMs, 0.9) }, timeToPrMs: { median: null, p90: null },
      tokensIn: a.tin, tokensOut: a.tout, costUsd: a.usd, lastUsed: a.last };
  });
}

/** Reads every run's state.json under `<home>/runs` and aggregates finished nodes (done/covered vs error) since `since`. */
export function orchStats(home: string, since: string | null, now = new Date()): OrchStats {
  const dir = join(home, "runs");
  const maps: Record<StatsGroup, Map<string, Acc>> = { models: new Map(), harnesses: new Map(), kinds: new Map() };
  let ok = 0, fail = 0;
  let ids: string[] = [];
  try { ids = readdirSync(dir); } catch { /* no runs yet */ }
  for (const id of ids) {
    let nodes: RawNode[] = [];
    try { nodes = (JSON.parse(readFileSync(join(dir, id, "state.json"), "utf8")) as { nodes?: RawNode[] }).nodes ?? []; } catch { continue; }
    for (const n of nodes) {
      const good = OK.has(n.status ?? "");
      if (!good && n.status !== "error") continue;
      const end = n.finished ?? null;
      if (since !== null && (end === null || end < since)) continue;
      const ms = n.started && end ? Date.parse(end) - Date.parse(n.started) : null;
      const dur = ms !== null && Number.isFinite(ms) && ms >= 0 ? ms : null;
      add(maps.models, n.model ?? "unknown", n, good, dur, end);
      add(maps.harnesses, n.profile ?? n.adapter ?? "unknown", n, good, dur, end);
      add(maps.kinds, n.role ?? "unspecified", n, good, dur, end);
      if (good) ok++; else fail++;
    }
  }
  return { since, generatedAt: now.toISOString(), totals: { nodes: ok + fail, succeeded: ok, failed: fail }, models: rows(maps.models), harnesses: rows(maps.harnesses), kinds: rows(maps.kinds) };
}
