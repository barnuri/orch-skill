import { statusEmoji } from "../../shared/emoji";
import type { Chat } from "../lib/chat-types";
import type { RunState } from "../../shared/types/run-state";

export function pageTitle(status: string, name: string): string {
  return `${statusEmoji(status)} ${name} - orch`;
}

export function runTitleStatus(run: RunState): string {
  const asks = run.orchestrator_state?.pending_asks ?? run.coordinator_state?.pending_asks ?? 0;
  if (asks > 0 || run.nodes.some((node) => node.status === "blocked-user" || node.needs_user)) {
    return "needs-user";
  }
  if (run.paused === true || run.stopped === true || run.nodes.some((node) => node.hold)) {
    return "held";
  }
  if (run.nodes.some((node) => node.status === "error") || run.status === "error") {
    return "error";
  }
  if (run.nodes.some((node) => node.stale === true)) {
    return "stale";
  }
  return run.status;
}

export function chatTitleStatus(chat: Chat, waitingForAnswer = false): string {
  if (waitingForAnswer || chat.status === "waiting" || chat.awaiting_answer === true) {
    return "needs-user";
  }
  if (chat.unread === 1) {
    return "needs-user";
  }
  if (chat.status === "running") {
    return "running";
  }
  return chat.status;
}
