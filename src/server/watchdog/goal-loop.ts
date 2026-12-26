import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeAtomic } from "../files/atomic-write";

// Goal loop state and policy: `<home>/watchdog/<run>/goal-loop.json` (stall per kind) and `goal-ack.json` (acked signatures).

export type GoalStall =
  | "ready-undispatched"
  | "ready-needs-prompt"
  | "running-idle"
  | "requirements-unowned"
  | "requirements-waiting"
  | "watch-missing"
  | "ask-unanswered"
  | "run-finishable"
  | "run-idle-with-open-work"
  | "idle-held-blockers"
  | "zero-running-stall";

export interface GoalStallState {
  signature: string;
  since: number;
  lastNudged: number | null;
  count: number;
  /** requirements-unowned: the signature the watchdog already ran `run heal` and `run advance` for. Absent in old files. */
  healedSignature?: string | null;
  /** When that heal ran (epoch ms). */
  healedAt?: number | null;
  /** run-idle-with-open-work: consecutive watchdog ticks that saw the same idle signature. */
  ticks?: number;
}

export interface GoalStalls {
  stalls: Record<string, GoalStallState>;
  takeoverAt?: number;
}

/** Actions per unchanged signature before the watchdog goes quiet; null means no cap (backoff only).
 * Tells stop after 2 nudges, requirements-waiting after 1; requirements-unowned is healed once. */
export const GOAL_ACTION_LIMIT: Readonly<Record<GoalStall, number | null>> = {
  "ready-undispatched": null,
  "ready-needs-prompt": null,
  "requirements-unowned": 1,
  "requirements-waiting": 1,
  "running-idle": 2,
  "watch-missing": 2,
  "ask-unanswered": 2,
  "run-finishable": 2,
  "run-idle-with-open-work": 3,
  "idle-held-blockers": 1,
  // Own bounded schedule (ZERO_RUNNING_*): never silenced by an ack, never by a coordinator route or a held-only queue.
  "zero-running-stall": null,
};

/** After this many wakes the hourly notices explicitly escalate. */
export const ZERO_RUNNING_MAX_ACTIONS = 12;
export const ZERO_RUNNING_BACKOFF_MS: readonly number[] = [120_000, 300_000, 900_000, 1_800_000, 3_600_000];

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The goal loop state of one run; a missing or malformed file is an empty state. Old files load unchanged. */
export function readGoalStalls(runDir: string): GoalStalls {
  const value = readJson(join(runDir, "goal-loop.json"));
  if (!isRecord(value) || !isRecord(value["stalls"])) {
    return { stalls: {} };
  }
  const takeoverAt = value["takeoverAt"];
  return { stalls: value["stalls"] as Record<string, GoalStallState>, ...(typeof takeoverAt === "number" ? { takeoverAt } : {}) };
}

// SQLite's writer lock dies with its process. The atomic JSON rename commits the slots for all readers,
// including the CLI digest. A crash before rename leaves them due, one after rename keeps their backoff.
export function claimGoalSlots(
  home: string,
  runDir: string,
  plan: (file: GoalStalls) => { next: GoalStalls; actions: Array<() => void> } | null,
): Array<() => void> {
  mkdirSync(runDir, { recursive: true });
  const lock = new Database(join(runDir, "goal-loop.lock"));
  try {
    lock.run("BEGIN IMMEDIATE");
    const file = readGoalStalls(runDir);
    const result = plan(file);
    if (!result) { return []; }
    if (JSON.stringify(file) !== JSON.stringify(result.next)) {
      writeAtomic(home, join(runDir, "goal-loop.json"), Buffer.from(JSON.stringify(result.next, null, 2) + "\n"));
    }
    return result.actions;
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "SQLITE_BUSY") { return []; }
    throw err;
  } finally {
    lock.close();
  }
}

/** Acknowledged signature per stall kind, from `goal-ack.json`. A missing or malformed file means no acks. */
export function readGoalAcks(runDir: string): Map<string, string> {
  const value = readJson(join(runDir, "goal-ack.json"));
  const acks = new Map<string, string>();
  if (!isRecord(value)) {
    return acks;
  }
  for (const [kind, entry] of Object.entries(value)) {
    if (isRecord(entry) && typeof entry["signature"] === "string") {
      acks.set(kind, entry["signature"]);
    }
  }
  return acks;
}

/**
 * True when the run's `inbox/orch` folder holds a pending tell the delivery gate held back (`last_error` "held: …").
 * Such a tell goes out only through a `run messages <run> retry` sweep.
 */
export function hasHeldTells(inboxDir: string): boolean {
  let names: string[];
  try {
    names = readdirSync(inboxDir);
  } catch {
    return false;
  }
  return names.some((name) => {
    if (!name.endsWith(".json")) {
      return false;
    }
    const msg = readJson(join(inboxDir, name));
    return isRecord(msg) && msg["status"] === "pending" && typeof msg["last_error"] === "string" && msg["last_error"].startsWith("held:");
  });
}

/** True when the coordinator record has a route that wakes it: an opencode session (`ses_…`), a pane or a terminal. */
export function coordinatorRouted(coordinator: unknown): boolean {
  if (!isRecord(coordinator)) {
    return false;
  }
  const session = coordinator["session_id"];
  const pane = coordinator["pane_id"];
  const terminal = coordinator["terminal"];
  return (typeof session === "string" && session.startsWith("ses_"))
    || (typeof pane === "string" && pane !== "")
    || (terminal !== undefined && terminal !== null && terminal !== "");
}

/** A pending tell untouched for `minAgeMs`: its delivery crashed or failed after the receipt was written. A sweep retries it. */
export function hasStalePendingTells(inboxDir: string, nowMs: number, minAgeMs: number): boolean {
  let names: string[];
  try {
    names = readdirSync(inboxDir);
  } catch {
    return false;
  }
  return names.some((name) => {
    if (!name.endsWith(".json")) return false;
    const path = join(inboxDir, name);
    const msg = readJson(path);
    if (!isRecord(msg) || msg["status"] !== "pending") return false;
    try {
      return nowMs - statSync(path).mtimeMs >= minAgeMs;
    } catch {
      return false;
    }
  });
}
