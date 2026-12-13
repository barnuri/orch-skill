import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { DeployChecksSummary, DeployHistoryItem } from "../../shared/types/build-info";
import { deployDir } from "./deploy-status";

export const HISTORY_LIMIT = 10;

interface HistoryLine {
  at?: unknown;
  ok?: unknown;
  sha?: unknown;
  ref?: unknown;
  reason?: unknown;
  skipped_checks?: unknown;
  skipped_detail?: unknown;
  state?: unknown;
  waiting?: unknown;
  checks?: unknown;
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function toChecks(v: unknown): DeployChecksSummary | null {
  if (typeof v !== "object" || v === null) return null;
  const c = v as Record<string, unknown>;
  const ignored = Array.isArray(c["ignored"]) ? (c["ignored"] as Record<string, unknown>[]).filter((i) => typeof i?.["name"] === "string").map((i) => ({ name: String(i["name"]), reason: String(i["reason"] ?? "") })) : [];
  return { host: text(c["host"]) ?? "unknown", waited: list(c["waited"]), ignored, failed: list(c["failed"]), pending: list(c["pending"]), retried: list(c["retried"]) };
}

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function toItem(line: HistoryLine, repoUrl: string | null): DeployHistoryItem | null {
  const at = text(line.at);
  if (at === null || typeof line.ok !== "boolean") return null;
  const sha = text(line.sha);
  return {
    at,
    ok: line.ok,
    state: line.state === "waiting" ? "waiting" : line.ok ? "deployed" : "failed",
    waiting: text(line.waiting),
    checks: toChecks(line.checks),
    sha,
    short: sha === null ? null : sha.slice(0, 7),
    ref: text(line.ref),
    reason: line.ok || line.state === "waiting" ? null : (text(line.reason) ?? "unknown"),
    skipped_checks: text(line.skipped_checks),
    skipped_detail: text(line.skipped_detail),
    checks_url: !line.ok && line.state !== "waiting" && sha !== null && repoUrl !== null ? `${repoUrl}/commit/${sha}/checks` : null,
  };
}

/** The newest deploy attempts from deploy/history.jsonl, newest first. Unreadable lines are skipped; no file means no items. */
export function readDeployHistory(home: string, repoUrl: string | null, limit = HISTORY_LIMIT): DeployHistoryItem[] {
  let raw: string;
  try {
    raw = readFileSync(join(deployDir(home), "history.jsonl"), "utf8");
  } catch {
    return [];
  }
  const items: DeployHistoryItem[] = [];
  for (const row of raw.split("\n").reverse()) {
    if (items.length >= limit) break;
    if (row.trim() === "") continue;
    try {
      const item = toItem(JSON.parse(row) as HistoryLine, repoUrl);
      if (item !== null) items.push(item);
    } catch {
      continue;
    }
  }
  return items;
}
