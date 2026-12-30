import { sandboxErrorText } from "./sandbox-error";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { ApiFailure, queryClient } from "../../api/queries";
import { describeFailure, type NonOk } from "../../api/result";
import { AutoMergeToggle, MergeButton } from "./PrMerge";
import { sandboxApi } from "../../api/sandbox";
import { Button, Chip, EmptyState, RefLink } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { POLL_MS } from "../../lib/constants";
import { TASK_BODY_MAX } from "../../../shared/dto/sandbox";
import { ACTIVE_STATES, issueLabel, RETRY_STATES, safeLink, taskPalette } from "./task-view";
import { DismissButton } from "./TaskRowActions";
import { TASKS_KEY } from "./use-sandbox-tasks";
import { SplitPanel } from "./SplitPanel";
import { useTaskEvents } from "./use-task-events";
import { selectionNote } from "./task-role";

/** Row detail: live event stream, last log lines, Retry, Cancel and the "Continue this task" box. */
export function TaskDetail({ taskId, onClose, embedded = false, hideRetry = false }: {
  readonly taskId: string; readonly onClose: () => void; readonly embedded?: boolean; readonly hideRetry?: boolean;
}) {
  const push = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const detailKey = `${hostQueryKey()}:${TASKS_KEY}:${taskId}`;
  const task = useQuery({
    queryKey: [detailKey],
    queryFn: async () => {
      const result = await sandboxApi.getTask(taskId);
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    refetchInterval: POLL_MS,
  });
  const { events, stream, error } = useTaskEvents(taskId);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent): void => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, embedded]);

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: [detailKey] });
    await queryClient.invalidateQueries({ queryKey: [`${hostQueryKey()}:${TASKS_KEY}`] });
  };
  const act = async (label: string, run: () => ReturnType<typeof sandboxApi.cancelTask>): Promise<void> => {
    setBusy(true);
    const result = await run();
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", describeFailure(result, `${label} failed`));
      return;
    }
    push("ok", `${label} accepted`);
    await refresh();
  };

  const Shell = ({ title, children }: { readonly title: string; readonly children: React.ReactNode }) => embedded ? <div className="sbx-embedded" aria-label={title}>{children}</div> : (
    <>
      <div className="sbx-scrim" onClick={onClose} aria-hidden="true" />
      <aside className="sbx-drawer" role="dialog" aria-modal="true" aria-label={title}>{children}</aside>
    </>
  );
  if (task.isPending) return <Shell title="Task detail"><PageLoader label="Loading task…" onRetry={() => { void task.refetch(); }} /></Shell>;
  if (task.isError) {
    return (
      <Shell title="Task detail"><div className="page-error" role="alert">
        <h2>Task failed to load</h2>
        <p className="muted">{sandboxErrorText(task.error.message)}</p>
        <Button onClick={() => { void task.refetch(); }}>Retry</Button>
      </div></Shell>
    );
  }
  const data = task.data;
  const pr = safeLink(data.pr_url);
  const logs = events.filter((event) => event.kind === "log").slice(-30);
  const note = selectionNote({ state: data.state, reason: data.reason, sources: data.sources });
  const changes = events.filter((event) => event.kind !== "log");
  return (
    <Shell title={`Task ${data.id}`}>
      <div className="sbx-drawer-head">
        <h2><RefLink kind="repo" href={`https://github.com/${data.repo}`}>{data.repo}</RefLink> <RefLink kind="task">{data.id}</RefLink></h2>
        {embedded ? null : <Button onClick={onClose} aria-label="Close task detail">Close</Button>}
      </div>
      <p className="sandbox-hint"><Chip status={taskPalette(data.state)}>{data.state}</Chip> {issueLabel(data)} {pr === null ? null : <RefLink kind="pr" href={pr}>Pull request</RefLink>} · attempt {data.attempts}</p>
      {pr === null ? null : <div className="sandbox-actions"><MergeButton taskId={taskId} /><AutoMergeToggle taskId={taskId} initial={data.auto_merge_pr === true} /></div>}
      <div className="sandbox-actions">
        {data.state === "dismissed" ? <DismissButton taskId={taskId} undo /> : null}
        {hideRetry ? null : <Button disabled={busy || !RETRY_STATES.includes(data.state)} onClick={() => { void act("Retry", () => sandboxApi.retryTask(taskId)); }}>Retry</Button>}
        <Button variant="danger" disabled={busy || !ACTIVE_STATES.includes(data.state)} onClick={() => { void act("Cancel", () => sandboxApi.cancelTask(taskId)); }}>Cancel</Button>
      </div>
      {(data.attempt_history ?? []).length === 0 ? null : (
        <>
          <h3>Earlier attempts</h3>
          <ol className="sandbox-events" aria-label="Earlier attempts">
            {(data.attempt_history ?? []).map((a) => (
              <li key={`${a.task_id}:${a.attempt}`}>Attempt {a.attempt} <Chip status={taskPalette(a.state)}>{a.state}</Chip> via {a.source} · {a.started ?? "unknown start"} to {a.updated}{a.reason === null ? "" : ` · ${a.reason}`}</li>
            ))}
          </ol>
        </>
      )}
      <SplitPanel taskId={taskId} queued={data.state === "queued"} />
      {(data.sources ?? []).length === 0 ? null : (
        <>
          <h3>Sources used</h3>
          <ol className="sandbox-events" aria-label="Sources used">
            {(data.sources ?? []).map((step, index) => (
              <li key={index}>{step.kind === "switch" ? `Switched away from ${step.source ?? "a source"}: ${step.reason ?? "quota"}` : step.kind === "selected" ? `Used ${step.source ?? "a source"}${step.model ? ` (${step.model})` : ""}` : `Waiting for quota${step.reason ? `: ${step.reason}` : ""}`}</li>
            ))}
          </ol>
        </>
      )}
      {note === null ? null : <p className="sandbox-hint" role="note">Selection: {note}</p>}
      <h3>Live events <Chip status={stream === "live" ? "done" : "waiting"}>{stream}</Chip></h3>
      {error === "" ? null : <p className="sandbox-error" role="alert">{error}</p>}
      {changes.length === 0 ? <EmptyState title="No events yet">State changes appear here while the task runs.</EmptyState> : <ol className="sandbox-events" aria-label="Task events">{changes.map((event, index) => <li key={index}>{event.text}</li>)}</ol>}
      <h3>Last log lines</h3>
      {logs.length === 0 ? <p className="muted">No worker output yet.</p> : <pre className="sandbox-log" aria-label="Worker log">{logs.map((event) => event.text).join("\n")}</pre>}
      <form className="sandbox-field" aria-label="Continue this task" onSubmit={(event) => {
        event.preventDefault();
        void act("Message", () => sandboxApi.sendMessage(taskId, text.trim())).then(() => setText(""));
      }}>
        <span>Continue this task</span>
        <textarea className="sandbox-input" rows={3} value={text} maxLength={TASK_BODY_MAX} onChange={(event) => setText(event.target.value)} placeholder="Tell the agent what to change. It starts another attempt on the same branch." />
        <Button variant="primary" type="submit" disabled={busy || text.trim() === ""}>Send message</Button>
      </form>
    </Shell>
  );
}
