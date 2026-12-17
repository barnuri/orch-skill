import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boardColumn, type BoardPrState } from "../../shared/board/board-column";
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

export function boardCards(paths: OrchPaths, scope: "active" | "all", days: number, now = Date.now()): BoardCard[] {
  const cutoff = now - days * 86_400_000;
  const runs = listRunsCached(paths).runs.filter((r) => (scope === "active" ? r.status === "running" : Date.parse(r.started) >= cutoff));
  return runs.flatMap((r) => boardCardsForRun(paths, r.run_id, now));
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
