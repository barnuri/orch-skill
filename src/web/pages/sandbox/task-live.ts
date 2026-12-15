import type { SandboxTask } from "../../../shared/dto/sandbox";
import { fmtDur, fmtTime, rel } from "../../lib/format";

export const LIVE_STATES = ["running", "queued", "waiting-quota"] as const;
export const isLive = (task: SandboxTask): boolean => (LIVE_STATES as readonly string[]).includes(task.state);

const REASON_MAX = 160;

/** The reason the dispatcher gave for the current wait: the task reason, else the last waiting-quota step. One line, cut at 160 characters. */
export function waitReason(task: SandboxTask): string | null {
  const step = task.sources?.findLast((entry) => entry.kind === "waiting-quota");
  const text = (task.reason ?? step?.reason ?? "").replace(/\s+/g, " ").trim();
  if (text === "") return null;
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX - 1)}…` : text;
}

/** The epoch milliseconds a waiting task is expected to wake up, when the dispatcher knows it. */
export function wakeAt(task: SandboxTask): number | null {
  const step = task.sources?.findLast((entry) => entry.kind === "waiting-quota");
  return typeof step?.until === "number" ? step.until : null;
}

/** One line for the card: the real state, once, with its time. */
export function liveTimeText(task: SandboxTask, now: number = Date.now()): string {
  const since = task.updated ?? task.started ?? null;
  if (task.state === "running") return task.started ? `running ${fmtDur(task.started)}` : "running";
  if (task.state === "waiting-quota") {
    const wake = wakeAt(task);
    const eta = wake !== null && wake > now ? `, wakes ${fmtTime(new Date(wake).toISOString())}` : "";
    return `waiting for quota since ${rel(since)}${eta}`;
  }
  return `queued since ${rel(since)}`;
}
