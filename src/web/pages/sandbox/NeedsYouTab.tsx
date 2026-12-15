import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import { describeFailure, type NonOk } from "../../api/result";
import { Button, Chip, EmptyState } from "../../components";
import { useToast } from "../../components/Toast";
import { rel } from "../../lib/format";
import { safeLink } from "./task-view";
import type { SandboxOverview } from "../../../shared/dto/sandbox";

const SHOWN = 4;
const taskHash = (id: string): string => `#/sandbox/tasks?task=${encodeURIComponent(id)}`;

export function needsTotal(data: SandboxOverview | null): number {
  return data === null ? 0 : data.needs_you.pull_requests.length + data.needs_you.failed.length + data.needs_you.chats.length;
}

/** Pull requests to review, failed tasks and chats that wait for an answer. */
export function NeedsYouTab({ data }: { readonly data: SandboxOverview }) {
  const { pull_requests: prs, failed, chats } = data.needs_you;
  const total = needsTotal(data);
  const [showAll, setShowAll] = useState(false);
  const hiddenTest = (data.hidden?.test_repo_pull_requests ?? 0) + (data.hidden?.test_repo_failed ?? 0);
  const hidden = [prs, failed, chats].reduce((sum, list) => sum + Math.max(0, list.length - SHOWN), 0);
  const note = hiddenTest > 0 ? <p className="sbx-muted" data-testid="hidden-test-repos">{hiddenTest} from test repos not counted. See Tasks and Results.</p> : null;
  if (total === 0) return <><EmptyState title="Nothing waits for you">No open pull request, failed task or unanswered chat.</EmptyState>{note}</>;
  return (
    <div className="sbx-card">
      <DismissOld count={failed.length} />
      {note}
      <ul className="ov-rows">
        {(showAll ? prs : prs.slice(0, SHOWN)).map((pr) => (
          <li key={pr.task_id}>
            <Chip status="blocked-user">Review</Chip>
            <span className="ov-main"><a href={safeLink(pr.pr_url) ?? undefined} target="_blank" rel="noreferrer">{pr.title}</a><span className="sbx-muted">{pr.repo} · {rel(pr.updated)}</span></span>
          </li>
        ))}
        {(showAll ? failed : failed.slice(0, SHOWN)).map((task) => <FailedRow key={task.task_id} task={task} />)}
        {(showAll ? chats : chats.slice(0, SHOWN)).map((chat) => (
          <li key={chat.chat_id}>
            <Chip status="waiting">Chat</Chip>
            <span className="ov-main"><a href="#/sandbox/chat">Question in {chat.repo} has no answer</a><span className="sbx-muted">{rel(chat.since)}</span></span>
          </li>
        ))}
      </ul>
      {hidden > 0 ? <Button onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer" : `Show ${hidden} more`}</Button> : null}
    </div>
  );
}

function DismissOld({ count }: { readonly count: number }) {
  const push = useToast();
  const client = useQueryClient();
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  if (count === 0) return null;
  const run = async (): Promise<void> => {
    setBusy(true);
    const result = await sandboxApi.dismissFailed(days);
    setBusy(false);
    push(result.kind === "ok" ? "ok" : "error", result.kind === "ok" ? `Dismissed ${result.body.dismissed} failed ${result.body.dismissed === 1 ? "task" : "tasks"}` : describeFailure(result as NonOk, "Could not dismiss"));
    await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:sandbox-overview`) });
  };
  return (
    <p className="sbx-line">
      <label>Dismiss failed older than <input type="number" min={0} max={3650} value={days} aria-label="Days" onChange={(e) => setDays(Math.max(0, Number(e.target.value) || 0))} style={{ width: "4.5rem" }} /> days</label>{" "}
      <Button disabled={busy} onClick={() => void run()}>{busy ? "Dismissing…" : "Dismiss old failed"}</Button>
    </p>
  );
}

function FailedRow({ task }: { readonly task: SandboxOverview["needs_you"]["failed"][number] }) {
  const push = useToast();
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const dismiss = async (): Promise<void> => {
    setBusy(true);
    const result = await sandboxApi.dismissTask(task.task_id);
    setBusy(false);
    push(result.kind === "ok" ? "ok" : "error", result.kind === "ok" ? `Dismissed ${task.title}` : describeFailure(result as NonOk, "Could not dismiss"));
    await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:sandbox-overview`) });
  };
  const retry = async (): Promise<void> => {
    setBusy(true);
    const result = await sandboxApi.retryTask(task.task_id);
    setBusy(false);
    push(result.kind === "ok" ? "ok" : "error", result.kind === "ok" ? `Retry queued for ${task.title}` : describeFailure(result as NonOk, "Could not retry"));
  };
  return (
    <li>
      <Chip status="error">Failed</Chip>
      <span className="ov-main">
        <a href={taskHash(task.task_id)}>{task.title}</a>
        <span className="sbx-muted">{task.repo} · {task.attempts === 0 ? "stopped before an attempt finished" : `${task.attempts} ${task.attempts === 1 ? "attempt" : "attempts"}`} · {rel(task.updated)}</span>
        <span className="ov-reason">{task.reason === null || task.reason === "" ? "No reason recorded." : task.reason}</span>
      </span>
      <Button disabled={busy} onClick={() => void retry()}>{busy ? "Retrying…" : "Retry"}</Button>
      <Button disabled={busy} onClick={() => void dismiss()}>Dismiss</Button>
    </li>
  );
}

