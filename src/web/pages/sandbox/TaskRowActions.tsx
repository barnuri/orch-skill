import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { hostQueryKey } from "../../api/hosts";
import { describeFailure } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button } from "../../components";
import { useConfirm } from "../../components/ConfirmDialog";
import { useToast } from "../../components/Toast";
import { ACTIVE_STATES, issueLabel, RETRY_STATES } from "./task-view";
import { isDismissed } from "./task-filters";
import { GROUPS_KEY } from "./use-sandbox-groups";
import { WAITING_QUERY_PREFIX } from "./use-waiting";
import { TASKS_KEY } from "./use-sandbox-tasks";

export function DismissButton({ taskId, undo = false }: { readonly taskId: string; readonly undo?: boolean }) {
  const push = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (): Promise<void> => {
    setBusy(true);
    const result = await (undo ? sandboxApi.undismissTask(taskId) : sandboxApi.dismissTask(taskId));
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", describeFailure(result, undo ? "Undo failed" : "Dismiss failed"));
      return;
    }
    push("ok", undo ? "Dismissal undone" : "Dismissed");
    const host = hostQueryKey();
    const keys = [TASKS_KEY, GROUPS_KEY, "sandbox-overview", WAITING_QUERY_PREFIX];
    await client.invalidateQueries({ predicate: (query) => keys.some((key) => String(query.queryKey[0]).startsWith(`${host}:${key}`)) });
  };
  const label = undo ? "Undo dismiss" : "Dismiss";
  return <Button disabled={busy} aria-label={undo ? `Undo dismiss of task ${taskId}` : `Dismiss task ${taskId}`} onClick={() => { void run(); }}>{label}</Button>;
}

/** Retry for a failed or cancelled task, Cancel for a queued or running one. Both ask first. */
export function TaskRowActions({ task }: { readonly task: SandboxTask }) {
  const confirm = useConfirm();
  const push = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const retry = RETRY_STATES.includes(task.state);
  const cancel = ACTIVE_STATES.includes(task.state);
  if (isDismissed(task)) { return <DismissButton taskId={task.id} undo />; }
  if (!retry && !cancel) { return null; }
  const name = `${task.repo} ${issueLabel(task)}`.trim();
  const run = async (): Promise<void> => {
    const label = retry ? "Retry" : "Cancel";
    const ok = await confirm(retry
      ? { title: `Retry ${name}?`, body: "The task goes back to the queue and a new worker attempt starts.", confirmLabel: "Retry", danger: false }
      : { title: `Cancel ${name}?`, body: "The worker stops and its Job is deleted. The task can be retried later.", confirmLabel: "Cancel task", danger: false });
    if (!ok) return;
    setBusy(true);
    const result = await (retry ? sandboxApi.retryTask(task.id) : sandboxApi.cancelTask(task.id));
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", describeFailure(result, `${label} failed`));
      return;
    }
    push("ok", `${label} accepted`);
    await client.invalidateQueries({ queryKey: [`${hostQueryKey()}:${TASKS_KEY}`] });
  };
  return (
    <>
    {task.state === "failed" ? <DismissButton taskId={task.id} /> : null}
    <Button disabled={busy} aria-label={`${retry ? "Retry" : "Cancel"} task ${task.id}`} onClick={() => { void run(); }}>
      {retry ? "Retry" : "Cancel"}
    </Button>
    </>
  );
}
