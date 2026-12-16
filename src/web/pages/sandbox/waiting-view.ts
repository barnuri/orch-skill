import { setupItemById, setupItemHash } from "../../../shared/setup-items";
import type { SandboxWaitingRow } from "../../../shared/dto/sandbox";
import { safeLink } from "./task-view";

export const KIND_LABEL: Readonly<Record<SandboxWaitingRow["kind"], string>> = {
  pull_request: "Review",
  failed: "Failed",
  input: "Question",
  credential: "Setup item",
  policy: "Policy",
  quota: "Quota",
};

/** Chip status per kind. Red only for a failed task. */
export const KIND_STATUS: Readonly<Record<SandboxWaitingRow["kind"], string>> = {
  pull_request: "blocked-user",
  failed: "error",
  input: "waiting",
  credential: "waiting",
  policy: "waiting",
  quota: "skipped",
};

/** The dashboard hash a row opens: task page, chat, Setup card or Guardrails. External PR links open from `rowExternal`. */
export function rowHash(row: SandboxWaitingRow): string {
  switch (row.link.kind) {
    case "task": return `#/sandbox/tasks?task=${encodeURIComponent(row.link.ref)}`;
    case "chat": return "#/sandbox/chat";
    case "setup": return setupItemById(row.link.ref) !== undefined ? setupItemHash(row.link.ref) : `#/sandbox/setup/models/${row.link.ref}`;
    case "guardrails": return "#/sandbox/guardrails";
    case "pr": return `#/sandbox/tasks?task=${encodeURIComponent(row.task_id ?? row.link.ref)}`;
  }
}

/** The pull request URL when the row has a safe http(s) one. */
export function rowExternal(row: SandboxWaitingRow): string | null {
  return safeLink(row.link.url);
}

export const CHECKS_LABEL = { passing: "Checks pass", failing: "Checks fail", pending: "Checks running", unknown: "Checks unknown" } as const;
export const CHECKS_STATUS = { passing: "done", failing: "error", pending: "waiting", unknown: "skipped" } as const;
