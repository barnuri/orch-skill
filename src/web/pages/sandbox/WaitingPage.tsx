import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import { describeFailure, type NonOk } from "../../api/result";
import { Button, Chip, EmptyState, PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { fmtTime, rel } from "../../lib/format";
import type { SandboxWaitingRow } from "../../../shared/dto/sandbox";
import { ShowTestToggle } from "./ShowTestToggle";
import { CHECKS_LABEL, CHECKS_STATUS, KIND_LABEL, KIND_STATUS, rowExternal, rowHash } from "./waiting-view";
import { useSandboxWaiting, WAITING_QUERY_PREFIX } from "./use-waiting";
import "./sandbox.css";
import "./overview.css";
import "./waiting.css";

/** Everything in the sandbox that waits for the owner, newest first. Refreshes every 15 s. */
export function WaitingPage() {
  const waiting = useSandboxWaiting();
  const data = waiting.data;
  return (
    <div className="sbx-page ov-page wf-page">
      <PageHead title="Waiting for you" subtitle="Pull requests, failed tasks, questions, logins and decisions that need you, newest first." />
      <ShowTestToggle hidden={data?.hidden.test_repo_items ?? null} />
      {waiting.state === "loading" ? <PageLoader label="Loading what waits for you…" onRetry={waiting.refetch} /> : null}
      {waiting.state === "error" ? (
        <div className="page-error" role="alert">
          <h2>The list is unavailable</h2>
          <p className="muted">{waiting.message}</p>
          <Button onClick={waiting.refetch}>Retry</Button>
        </div>
      ) : null}
      {data === null ? null : <Summary data={data} />}
      {data === null ? null : data.rows.length === 0 ? (
        <EmptyState title="Nothing waits for you">No pull request, failed task, question, login or decision is open.</EmptyState>
      ) : (
        <ul className="sbx-card wf-rows" aria-label="Waiting for you">
          {data.rows.map((row) => <Row key={row.id} row={row} />)}
        </ul>
      )}
    </div>
  );
}

function Summary({ data }: { readonly data: NonNullable<ReturnType<typeof useSandboxWaiting>["data"]> }) {
  const items = (Object.keys(KIND_LABEL) as Array<keyof typeof KIND_LABEL>).filter((kind) => data.counts[kind] > 0);
  if (items.length === 0) return null;
  return (
    <p className="wf-summary" aria-label="Counts">
      <strong data-testid="waiting-total">{data.count} waiting</strong>
      {items.map((kind) => <span key={kind} className="sbx-muted">{KIND_LABEL[kind]} {data.counts[kind]}</span>)}
    </p>
  );
}

function Row({ row }: { readonly row: SandboxWaitingRow }) {
  const external = rowExternal(row);
  const href = rowHash(row);
  return (
    <li className="wf-row" data-kind={row.kind} data-informational={row.informational ? "1" : undefined}>
      <Chip status={KIND_STATUS[row.kind]}>{KIND_LABEL[row.kind]}</Chip>
      <span className="ov-main">
        <a href={external ?? href} {...(external === null ? {} : { target: "_blank", rel: "noreferrer" })}>{row.title}</a>
        <span className="sbx-muted" title={fmtTime(row.updated)}>{row.repo === null ? "" : `${row.repo} · `}{rel(row.updated)}{row.eta === null ? "" : ` · resumes ${rel(row.eta)}`}</span>
        {row.detail === null || row.detail === "" ? null : <span className="ov-reason">{row.detail}</span>}
        <span className="wf-chips">
          {row.checks === null ? null : <Chip status={CHECKS_STATUS[row.checks]}>{CHECKS_LABEL[row.checks]}</Chip>}
          {row.auto_merge === null ? null : <Chip status={row.auto_merge.allowed ? "done" : "skipped"} title={row.auto_merge.reason}>{row.auto_merge.allowed ? "Auto-merge on" : "Auto-merge off"}</Chip>}
        </span>
        {row.kind === "input" && row.task_id !== null ? <AnswerBox taskId={row.task_id} /> : null}
      </span>
      <Actions row={row} external={external} href={href} />
    </li>
  );
}

function Actions({ row, external, href }: { readonly row: SandboxWaitingRow; readonly external: string | null; readonly href: string }) {
  const push = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const refresh = (): Promise<void> => client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:${WAITING_QUERY_PREFIX}`) });
  const run = async (label: string, call: () => Promise<{ kind: string }>): Promise<void> => {
    setBusy(true);
    const result = await call();
    setBusy(false);
    push(result.kind === "ok" ? "ok" : "error", result.kind === "ok" ? `${label}: ${row.title}` : describeFailure(result as NonOk, `Could not ${label.toLowerCase()}`));
    await refresh();
  };
  const taskId = row.task_id;
  const logHref = taskId === null ? null : `#/sandbox/tasks?task=${encodeURIComponent(taskId)}`;
  return (
    <span className="wf-actions">
      {row.action.kind === "retry" && taskId !== null ? <Button disabled={busy} onClick={() => void run("Retry queued", () => sandboxApi.retryTask(taskId))}>{busy ? "Working…" : row.action.label}</Button> : null}
      {row.action.kind === "approve" && taskId !== null ? <Button disabled={busy} onClick={() => void run("Plan approved", () => sandboxApi.approveSplit(taskId))}>{busy ? "Working…" : row.action.label}</Button> : null}
      {row.action.kind === "open" ? <a className="btn primary" href={external ?? href} {...(external === null ? {} : { target: "_blank", rel: "noreferrer" })}>{row.action.label}</a> : null}
      {row.action.kind === "setup" || row.action.kind === "guardrails" ? <a className="btn primary" href={href}>{row.action.label}</a> : null}
      {row.action.kind === "info" ? <span className="sbx-muted">{row.action.label}</span> : null}
      {row.kind === "failed" && taskId !== null ? <Button disabled={busy} onClick={() => void run("Cancelled", () => sandboxApi.cancelTask(taskId))}>Cancel</Button> : null}
      {row.kind === "failed" && logHref !== null ? <a className="btn" href={logHref}>Open log</a> : null}
      {row.secondary?.kind === "guardrails" ? <a className="btn" href="#/sandbox/guardrails">{row.secondary.label}</a> : null}
    </span>
  );
}

function AnswerBox({ taskId }: { readonly taskId: string }) {
  const push = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (): Promise<void> => {
    setBusy(true);
    const result = await sandboxApi.sendMessage(taskId, text.trim());
    setBusy(false);
    if (result.kind === "ok") setText("");
    push(result.kind === "ok" ? "ok" : "error", result.kind === "ok" ? "Answer sent" : describeFailure(result as NonOk, "Could not send the answer"));
  };
  return (
    <form className="wf-answer" onSubmit={(event) => { event.preventDefault(); if (text.trim() !== "") void send(); }}>
      <input type="text" value={text} aria-label="Your answer" placeholder="Write your answer" onChange={(event) => setText(event.target.value)} />
      <Button disabled={busy || text.trim() === ""} type="submit">{busy ? "Sending…" : "Send"}</Button>
    </form>
  );
}
