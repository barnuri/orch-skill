import { isSandboxTaskState, type SandboxTaskState } from "../../../shared/dto/sandbox";

/** The shared status palette key that colours each task state. The state word stays visible text. */
export const STATE_PALETTE: Readonly<Record<SandboxTaskState, string>> = {
  queued: "skipped",
  "waiting-quota": "skipped",
  running: "waiting",
  "pr-open": "blocked-user",
  "waiting-review": "blocked-user",
  done: "done",
  failed: "error",
  cancelled: "skipped",
  rejected: "skipped",
  dismissed: "skipped",
};

export function taskPalette(state: string): string {
  return isSandboxTaskState(state) ? STATE_PALETTE[state] : "skipped";
}

export const ACTIVE_STATES: readonly string[] = ["queued", "waiting-quota", "running"] satisfies SandboxTaskState[];
export const RETRY_STATES: readonly string[] = ["failed", "cancelled"] satisfies SandboxTaskState[];

export function issueLabel(task: { readonly issue?: number | string | null | undefined }): string {
  return task.issue === null || task.issue === undefined ? "" : `#${String(task.issue).replace(/^#/, "")}`;
}

/** `last activity 4m ago`, for a running task. Null when the task shows no activity time. */
export function activityLabel(task: { readonly state: string; readonly last_activity?: string | null | undefined }, now: number = Date.now()): string | null {
  if (task.state !== "running" || !task.last_activity) return null;
  const minutes = Math.max(0, Math.floor((now - Date.parse(task.last_activity)) / 60_000));
  return `last activity ${minutes}m ago`;
}

/** Only https links from the dispatcher become anchors. */
export function safeLink(url: string | null | undefined): string | null {
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

/** `provider/model-name-2026` becomes `model-name-2026`: the last path segment, for a narrow column. The full id stays in a tooltip. */
export function shortModel(model: string | null | undefined): string {
  if (model === null || model === undefined || model === "") return "not set";
  return model.split("/").at(-1) ?? model;
}

import type { SandboxGroupState } from "../../../shared/dto/sandbox";

export const GROUP_PALETTE: Readonly<Record<SandboxGroupState, string>> = {
  queued: "skipped",
  running: "waiting",
  done: "done",
  partial: "partial",
  failed: "error",
  cancelled: "skipped",
};

/** Ids of the tasks that belong to a group. Those tasks show inside the group row, never as loose rows. */
export function groupChildIds(groups: readonly { readonly children: readonly { readonly id: string | null }[] }[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const group of groups) for (const child of group.children) if (child.id !== null) ids.add(child.id);
  return ids;
}
