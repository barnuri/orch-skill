import type { SandboxTaskState } from "../../../shared/dto/sandbox";

/** The shared status palette key that colours each task state. The state word stays visible text. */
export const STATE_PALETTE: Readonly<Record<SandboxTaskState, string>> = {
  queued: "skipped",
  running: "waiting",
  "pr-open": "blocked-user",
  done: "done",
  failed: "error",
  cancelled: "skipped",
};

export const ACTIVE_STATES: readonly SandboxTaskState[] = ["queued", "running"];
export const RETRY_STATES: readonly SandboxTaskState[] = ["failed", "cancelled"];

export function issueLabel(task: { readonly issue?: number | string | null | undefined }): string {
  return task.issue === null || task.issue === undefined ? "" : `#${String(task.issue).replace(/^#/, "")}`;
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
