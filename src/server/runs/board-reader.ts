import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boardColumn, runColumn, type BoardPrState } from "../../shared/board/board-column";
import { extractLinks } from "../../shared/board/board-links";
import type { BoardCard, NodeTrace } from "../../shared/dto/board";
import type { RunNode } from "../../shared/types/run-node";
import type { OrchPaths } from "../types/orch-paths";
import { peekOverview } from "./overview-route";
import { listRunsCached, readRun } from "./runs-reader";

const SUMMARY_MAX = 200;
const HANDOFF_MAX = 64 * 1024;

function readText(file: string, max: number): string | null {
  try {
    return existsSync(file) ? readFileSync(file, "utf8").slice(0, max) : null;
  } catch {
    return null;
  }
}

function nodeOut(paths: OrchPaths, runId: string, node: { id: string; out_dir?: unknown }): string {
  return typeof node.out_dir === "string" && node.out_dir !== "" ? node.out_dir : join(paths.runs, runId, "out", node.id);
}

function firstLine(text: string | null): string | null {
  if (text === null) return null;
  for (const line of text.split("\n")) {
    const t = line.replace(/^#+\s*/, "").trim();
    if (t !== "") return t;
  }
  return null;
}

function durationMs(node: RunNode, now: number): number | null {
  const timing = node.timing as { run_ms?: number | null } | null | undefined;
  if (typeof timing?.run_ms === "number") return timing.run_ms;
  const start = Date.parse(node.started_at ?? node.started ?? "");
  if (Number.isNaN(start)) return null;
  const end = node.finished_at ?? node.finished;
  const stop = end ? Date.parse(end) : node.status === "running" ? now : Number.NaN;
  return Number.isNaN(stop) ? null : Math.max(0, stop - start);
}

function requirementStatuses(paths: OrchPaths, runId: string): Map<string, string> {
  const out = new Map<string, string>();
  const text = readText(join(paths.runs, runId, "requirements.json"), 4_000_000);
  if (text === null) return out;
  try {
    for (const r of JSON.parse(text)?.requirements ?? []) {
      for (const n of Array.isArray(r.nodes) ? r.nodes : []) {
        // A node is cancelled only when every requirement naming it is superseded or waived.
        const prev = out.get(n);
        const cancelled = r.status === "superseded" || r.status === "waived";
        if (prev === undefined || !cancelled) out.set(n, cancelled ? r.status : "active");
      }
    }
  } catch {
    return out;
  }
  return out;
}

export function boardCardsForRun(paths: OrchPaths, runId: string, now = Date.now()): BoardCard[] {
  const loaded = readRun(paths, runId);
  if (loaded.kind !== "ok") return [];
  const run = loaded.run as unknown as { title?: string; paused?: boolean; nodes: RunNode[]; edges: [string, string][] };
  const byId = new Map(run.nodes.map((n) => [n.id, n]));
  const overview = peekOverview(join(paths.runs, ".."), runId);
  const prs = overview?.pull_requests ?? [];
  const reqs = requirementStatuses(paths, runId);
  const cards: BoardCard[] = [];
  for (const node of run.nodes) {
    const waitingOn = (run.edges ?? []).filter(([, to]) => to === node.id).map(([from]) => from).filter((from) => byId.get(from)?.status !== "done");
    const out = nodeOut(paths, runId, node);
    const handoff = readText(join(out, "handoff.md"), 4096);
    const links = extractLinks(handoff, node.result_reason, typeof node.prompt === "string" ? node.prompt.slice(0, 20_000) : null);
    const pull = links.pr_url === null ? undefined : prs.find((p) => p.url === links.pr_url);
    const prState: BoardPrState = links.pr_url === null ? "unknown" : pull?.state === "merged" ? "merged" : pull?.state === "open" ? "open" : pull?.state === "closed" ? "closed" : "unknown";
    const column = boardColumn({
      node,
      runPaused: run.paused === true && node.status === "running",
      waitingOn,
      pr: links.pr_url === null ? null : { state: prState },
      requirementStatus: reqs.get(node.id) === "active" ? null : reqs.get(node.id) ?? null,
    });
    const summary = firstLine(handoff) ?? node.result_reason ?? "";
    cards.push({
      id: node.id,
      source: "run",
      group: runId,
      group_title: run.title ?? runId,
      label: node.label,
      summary: (summary === "" ? "no handoff" : summary).slice(0, SUMMARY_MAX),
      column,
      status: node.status,
      duration_ms: durationMs(node, now),
      issue_url: links.issue_url,
      pr_url: links.pr_url,
      pr_state: prState,
      updated: node.finished_at ?? node.finished ?? node.started_at ?? node.started ?? null,
    });
  }
  return cards;
}

/** One card for the whole run: name, mapped column, node counts, newest activity and the first PR or issue of its nodes. */
export function runCardFor(paths: OrchPaths, runId: string, nodeCards: readonly BoardCard[], now = Date.now()): BoardCard | null {
  const loaded = readRun(paths, runId);
  if (loaded.kind !== "ok") return null;
  const run = loaded.run as unknown as { title?: string; status: string; started?: string; paused?: boolean; stopped?: boolean; nodes: RunNode[] };
  const nodes = run.nodes ?? [];
  const waitingOnUser = nodes.filter((n) => n.status === "blocked-user" || (typeof n.needs_user === "string" && n.needs_user !== "")).length;
  const stale = nodes.filter((n) => n.status === "running" && (n.stale === true || n.stalled === true)).length;
  const done = nodes.filter((n) => n.status === "done").length;
  const running = nodes.filter((n) => n.status === "running").length;
  const failed = nodes.filter((n) => n.status === "error").length;
  const updated = nodeCards.map((c) => c.updated ?? "").sort().pop() || null;
  return {
    id: runId, source: "run-card", group: runId, group_title: run.title ?? runId, label: run.title ?? runId,
    summary: `${done}/${nodes.length} done${running > 0 ? `, ${running} running` : ""}${failed > 0 ? `, ${failed} failed` : ""}`,
    column: runColumn({ status: run.status, paused: run.paused, stopped: run.stopped, waitingOnUser, stale }),
    status: run.status, duration_ms: run.started && !Number.isNaN(Date.parse(run.started)) ? Math.max(0, now - Date.parse(run.started)) : null,
    issue_url: nodeCards.find((c) => c.issue_url !== null)?.issue_url ?? null,
    pr_url: nodeCards.find((c) => c.pr_url !== null)?.pr_url ?? null,
    pr_state: nodeCards.find((c) => c.pr_url !== null)?.pr_state ?? "unknown",
    updated, run: { done, running, failed, total: nodes.length, started: run.started ?? null, run_status: run.status },
  };
}

export function boardCards(paths: OrchPaths, scope: "active" | "all", days: number, now = Date.now()): BoardCard[] {
  const cutoff = now - days * 86_400_000;
  const all = listRunsCached(paths).runs;
  const active = new Set(all.filter((r) => (scope === "active" ? r.status === "running" : Date.parse(r.started) >= cutoff)).map((r) => r.run_id));
  const out: BoardCard[] = [];
  // Run cards cover the last `days` days in every status; node cards follow `scope`.
  for (const r of all) {
    const recent = r.status === "running" || Date.parse(r.started) >= cutoff;
    if (!recent && !active.has(r.run_id)) continue;
    const nodes = active.has(r.run_id) ? boardCardsForRun(paths, r.run_id, now) : [];
    const nodeCards = nodes.length > 0 ? nodes : boardCardsForRun(paths, r.run_id, now);
    const card = runCardFor(paths, r.run_id, nodeCards, now);
    if (card !== null) out.push(card);
    out.push(...nodes);
  }
  return out;
}

export function nodeTrace(paths: OrchPaths, runId: string, nodeId: string): NodeTrace | null {
  const loaded = readRun(paths, runId);
  if (loaded.kind !== "ok") return null;
  const node = (loaded.run as unknown as { nodes: RunNode[] }).nodes.find((n) => n.id === nodeId);
  if (node === undefined) return null;
  return {
    run_id: runId,
    node: nodeId,
    status: node.status,
    handoff: readText(join(nodeOut(paths, runId, node), "handoff.md"), HANDOFF_MAX),
    result_reason: node.result_reason ?? null,
    error: node.error ?? null,
    attempts: (node.attempts ?? []).map((a) => ({ error: a.error, finished: a.finished, log_tail: a.log_tail ?? [] })),
    log_tail: node.log_tail ?? [],
  };
}
