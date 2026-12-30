import { sandboxTaskState } from "../dto/sandbox";
import type { BoardCard } from "../dto/board";
import { sandboxTaskColumn } from "./board-column";
import { groupFailures } from "./group-failures";

export interface SandboxTaskLike {
  id: string;
  repo: string;
  issue?: number | string | null;
  issue_url?: string | null;
  state: string;
  dismissed?: { by: string; at: string } | null;
  pr_url?: string | null;
  started?: string | null;
  updated?: string | null;
  reason?: string | null;
  attempts?: number;
  title?: unknown;
  merged?: unknown;
  isTest?: boolean;
  test_repo?: boolean;
  attempt_history?: readonly { task_id: string }[];
  children?: readonly { task_id: string | null }[] | null;
}

/** Tasks without the earlier attempts that another listed task names in its attempt_history. Shared by the board and the tasks page. */
export function foldAttempts<T extends { id: string; attempt_history?: readonly { task_id: string }[] }>(tasks: readonly T[]): T[] {
  const superseded = new Set<string>();
  for (const t of tasks) for (const a of t.attempt_history ?? []) if (a.task_id !== t.id) superseded.add(a.task_id);
  return tasks.filter((t) => !superseded.has(t.id));
}

// FNV-1a keeps failure versions synchronous even on origins without Web Crypto.
export function failureFingerprint(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * prime);
  }
  return hash.toString(16);
}

/** Board cards for the tasks of one agent-sandbox host. */
export function sandboxCards(hostId: string, hostName: string, tasks: readonly SandboxTaskLike[], now = Date.now()): BoardCard[] {
  const cards = foldAttempts(tasks).map((t) => {
    const state = sandboxTaskState(t);
    const started = Date.parse(t.started ?? "");
    const ended = state === "running" || state === "queued" ? now : Date.parse(t.updated ?? "");
    const merged = t.merged === true;
    const title = typeof t.title === "string" && t.title !== "" ? t.title : (t.issue != null ? `issue ${t.repo}#${t.issue}` : t.repo);
    return {
      id: t.id,
      source: "sandbox",
      group: hostId,
      group_title: hostName,
      label: title,
      repo: t.repo,
      summary: (t.reason ?? state).slice(0, 200),
      failure_id: state === "failed" ? failureFingerprint(JSON.stringify([t.reason, t.attempts, t.started])) : undefined,
      column: sandboxTaskColumn({ state, merged, reason: t.reason }),
      status: state,
      duration_ms: Number.isNaN(started) || Number.isNaN(ended) ? null : Math.max(0, ended - started),
      issue_url: t.issue_url ?? null,
      pr_url: t.pr_url ?? null,
      pr_state: merged ? "merged" : t.pr_url ? "open" : "unknown",
      updated: t.updated ?? t.started ?? null,
      test_repo: t.isTest === true || t.test_repo === true,
    } satisfies BoardCard;
  });
  return groupFailures(tasks, cards);
}
