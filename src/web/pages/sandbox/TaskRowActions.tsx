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
import { TASKS_KEY } from "./use-sandbox-tasks";

/** Retry for a failed or cancelled task, Cancel for a queued or running one. Both ask first. */
export function TaskRowActions({ task }: { readonly task: SandboxTask }) {
  const confirm = useConfirm();
  const push = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const retry = RETRY_STATES.includes(task.state);
  const cancel = ACTIVE_STATES.includes(task.state);
  const dismissed = task.dismissed !== null && task.dismissed !== undefined;
  const dismissable = task.state === "failed" && !dismissed;
  if (!retry && !cancel && !dismissed) return null;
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
  const dismissRun = async (undo: boolean): Promise<void> => {
    setBusy(true);
    const result = await (undo ? sandboxApi.undismissTask(task.id) : sandboxApi.dismissTask(task.id));
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", describeFailure(result, undo ? "Undo failed" : "Dismiss failed"));
      return;
    }
    push("ok", undo ? "Back in Needs you" : "Dismissed");
    await client.invalidateQueries({ queryKey: [`${hostQueryKey()}:${TASKS_KEY}`] });
    await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:sandbox-overview`) });
  };
  if (dismissed && !retry && !cancel) {
    return <Button disabled={busy} aria-label={`Undo dismiss of task ${task.id}`} onClick={() => { void dismissRun(true); }}>Undo dismiss</Button>;
  }
  return (
    <>
    {dismissable ? <Button disabled={busy} aria-label={`Dismiss task ${task.id}`} onClick={() => { void dismissRun(false); }}>Dismiss</Button> : null}
    <Button disabled={busy} aria-label={`${retry ? "Retry" : "Cancel"} task ${task.id}`} onClick={() => { void run(); }}>
      {retry ? "Retry" : "Cancel"}
    </Button>
    </>
  );
}
