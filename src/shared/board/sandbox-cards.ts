import type { BoardCard } from "../dto/board";
import { sandboxTaskColumn } from "./board-column";

export interface SandboxTaskLike {
  id: string;
  repo: string;
  issue?: number | string | null;
  issue_url?: string | null;
  state: string;
  pr_url?: string | null;
  started?: string | null;
  updated?: string | null;
  reason?: string | null;
  title?: unknown;
  merged?: unknown;
  isTest?: boolean;
  test_repo?: boolean;
}

/** Board cards for the tasks of one agent-sandbox host. */
export function sandboxCards(hostId: string, hostName: string, tasks: readonly SandboxTaskLike[], now = Date.now()): BoardCard[] {
  return tasks.map((t) => {
    const started = Date.parse(t.started ?? "");
    const ended = t.state === "running" || t.state === "queued" ? now : Date.parse(t.updated ?? "");
    const merged = t.merged === true;
    const title = typeof t.title === "string" && t.title !== "" ? t.title : (t.issue != null ? `issue ${t.repo}#${t.issue}` : t.repo);
    return {
      id: t.id,
      source: "sandbox",
      group: hostId,
      group_title: hostName,
      label: title,
      repo: t.repo,
      summary: (t.reason ?? t.state).slice(0, 200),
      column: sandboxTaskColumn({ state: t.state, merged }),
      status: t.state,
      duration_ms: Number.isNaN(started) || Number.isNaN(ended) ? null : Math.max(0, ended - started),
      issue_url: t.issue_url ?? null,
      pr_url: t.pr_url ?? null,
      pr_state: merged ? "merged" : t.pr_url ? "open" : "unknown",
      updated: t.updated ?? t.started ?? null,
      test_repo: t.isTest === true || t.test_repo === true,
    } satisfies BoardCard;
  });
}
