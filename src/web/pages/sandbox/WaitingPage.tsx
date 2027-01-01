import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import { describeFailure, type NonOk } from "../../api/result";
import { Button, Chip, EmptyState, PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { fmtTime, rel } from "../../lib/format";
import type { SandboxWaitingRow } from "../../../shared/dto/sandbox";
import { AutoMergeToggle, MergeButton } from "./PrMerge";
import { ShowTestToggle } from "./ShowTestToggle";
import { setShowTest, useShowTest } from "./show-test-repos";
import { isDismissible, setShowNotWanted, useShowNotWanted } from "./not-wanted";
import { DismissAll } from "./DismissAll";
import { Toggle } from "../../components/Toggle";
import { applyFilter, isShown, KIND_ICON, kindsOf, loadFilter, resetFilter, saveFilter, showAllKinds, toggleKind, type WaitingFilter } from "./waiting-filter";
import { CHECKS_LABEL, CHECKS_STATUS, KIND_LABEL, KIND_STATUS, rowExternal, rowHash } from "./waiting-view";
import { useSandboxWaiting, WAITING_QUERY_PREFIX } from "./use-waiting";
import "./sandbox.css";
import "./overview.css";
import "./waiting.css";

/** Everything in the sandbox that waits for the owner, newest first. Refreshes every 15 s. */
export function WaitingPage() {
  const waiting = useSandboxWaiting();
  const data = waiting.data;
  const showTest = useShowTest();
  const showNotWanted = useShowNotWanted();
  const push = useToast();
  const client = useQueryClient();
  const [undo, setUndo] = useState<{ id: string; title: string } | null>(null);
  const mark = async (id: string, title: string, notWanted: boolean): Promise<void> => {
    const result = await sandboxApi.setNotWanted(id, notWanted);
    push(result.kind === "ok" ? "ok" : "error", result.kind === "ok" ? `${notWanted ? "Not wanted" : "Wanted again"}: ${title}` : describeFailure(result as NonOk, "Could not save"));
    if (result.kind === "ok") setUndo(notWanted ? { id, title } : null);
    await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:${WAITING_QUERY_PREFIX}`) });
  };
  const [kinds, setKinds] = useState<readonly string[]>(() => loadFilter(window.localStorage).hidden);
  useEffect(() => {
    const saved = loadFilter(window.localStorage);
    if (saved.showTest !== showTest && window.localStorage.getItem("sandbox.waitingFilter.v1") !== null && !/[?&]test=/.test(window.location.hash + window.location.search)) setShowTest(saved.showTest);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const filter: WaitingFilter = { hidden: kinds, showTest };
  const change = (next: WaitingFilter): void => { setKinds(next.hidden); saveFilter(window.localStorage, next); if (next.showTest !== showTest) setShowTest(next.showTest); };
  useEffect(() => { saveFilter(window.localStorage, { hidden: kinds, showTest }); }, [kinds, showTest]);
  const view = data === null ? null : applyFilter(data.rows, filter);
  return (
    <div className="sbx-page ov-page wf-page">
      <PageHead title="Waiting for you" subtitle="Pull requests, failed tasks, questions, logins and decisions that need you, newest first." />
      <ShowTestToggle hidden={data?.hidden.test_repo_items ?? null} />
      <span className="sbx-test-toggle">
        <Toggle label="Show not wanted" on={showNotWanted} onChange={setShowNotWanted} />
        <span>Show not wanted</span>
        {!showNotWanted && (data?.hidden.not_wanted ?? 0) > 0 ? <span className="sbx-muted" role="status">{data?.hidden.not_wanted} not wanted</span> : null}
      </span>
      {undo === null ? null : <p role="status" className="sbx-muted">Marked not wanted: {undo.title} <Button onClick={() => void mark(undo.id, undo.title, false)}>Undo</Button></p>}
      {view === null ? null : <DismissAll what="waiting items" getIds={() => view.rows.filter((row) => row.not_wanted !== true && isDismissible(row.id)).map((row) => row.id)} />}
      {waiting.state === "loading" ? <PageLoader label="Loading what waits for you…" onRetry={waiting.refetch} /> : null}
      {waiting.state === "error" ? (
        <div className="page-error" role="alert">
          <h2>The list is unavailable</h2>
          <p className="muted">{waiting.message}</p>
          <Button onClick={waiting.refetch}>Retry</Button>
        </div>
      ) : null}
      {data === null || view === null ? null : <Summary data={data} filter={filter} visible={view.rows.length} hidden={view.hidden} onChange={change} />}
      {data === null ? null : view?.rows.length === 0 && view.hidden === 0 ? (
        <EmptyState title="Nothing waits for you">No pull request, failed task, question, login or decision is open.</EmptyState>
      ) : (
        <ul className="sbx-card wf-rows" aria-label="Waiting for you">
          {(view?.rows ?? []).map((row) => <Row key={row.id} row={row} onMark={mark} />)}
        </ul>
      )}
    </div>
  );
}

function Summary({ data, filter, visible, hidden, onChange }: { readonly data: NonNullable<ReturnType<typeof useSandboxWaiting>["data"]>; readonly filter: WaitingFilter; readonly visible: number; readonly hidden: number; readonly onChange: (f: WaitingFilter) => void }) {
  const counts = data.counts as Readonly<Record<string, number>>;
  const items = kindsOf(Object.keys(KIND_LABEL), counts);
  if (items.length === 0) return null;
  return (
    <div className="wf-summary" aria-label="Counts">
      <strong data-testid="waiting-total">{hidden > 0 ? `${visible} shown · ${data.count} waiting` : `${data.count} waiting`}</strong>
      {items.map((kind) => {
        const on = isShown(filter, kind);
        const label = (KIND_LABEL as Record<string, string>)[kind] ?? kind;
        return (
          <button key={kind} type="button" className={`wf-kind ${on ? "on" : "off"}`} aria-pressed={on} data-kind={kind} onClick={() => onChange(toggleKind(filter, kind))}>
            <Chip status={(KIND_STATUS as Record<string, string>)[kind] ?? "waiting"}>
              <span aria-hidden="true">{KIND_ICON[kind] ?? "•"} </span>{label} {counts[kind]}
            </Chip>
            <span className="sbx-muted">{on ? "on" : "off"}</span>
          </button>
        );
      })}
      <Button onClick={() => onChange(showAllKinds(filter))}>All</Button>
      <Button onClick={() => onChange(resetFilter())}>Reset</Button>
      {hidden > 0 ? <span className="sbx-muted" role="status">{hidden} hidden <Button onClick={() => onChange(showAllKinds(filter))}>Show</Button></span> : null}
    </div>
  );
}

function Row({ row, onMark }: { readonly row: SandboxWaitingRow; readonly onMark: (id: string, title: string, notWanted: boolean) => Promise<void> }) {
  const external = rowExternal(row);
  const href = rowHash(row);
  const [merged, setMerged] = useState(false);
  if (merged) return null;
  return (
    <li className="wf-row" data-kind={row.kind} data-informational={row.informational ? "1" : undefined}>
      <Chip status={KIND_STATUS[row.kind]}>{KIND_LABEL[row.kind]}</Chip>
      {row.not_wanted === true ? <Chip status="skipped">Not wanted</Chip> : null}
      <span className="ov-main">
        <a href={external ?? href} {...(external === null ? {} : { target: "_blank", rel: "noreferrer" })}>{row.title}</a>
        <span className="sbx-muted" title={fmtTime(row.updated)}>{row.repo === null ? "" : `${row.repo} · `}{rel(row.updated)}{row.eta === null ? "" : ` · resumes ${rel(row.eta)}`}</span>
        {row.detail === null || row.detail === "" ? null : <span className="ov-reason">{row.detail}</span>}
        <span className="wf-chips">
          {row.checks === null ? null : <Chip status={CHECKS_STATUS[row.checks]}>{CHECKS_LABEL[row.checks]}</Chip>}
          {row.auto_merge === null ? null : <Chip status={row.auto_merge.allowed ? "done" : "skipped"} title={row.auto_merge.reason}>{row.auto_merge.allowed ? "Auto-merge on" : "Auto-merge off"}</Chip>}
        </span>
        {row.kind === "pull_request" && row.task_id !== null ? <span className="wf-chips"><AutoMergeToggle taskId={row.task_id} initial={row.auto_merge_pr === true} /></span> : null}
        {row.kind === "input" && row.task_id !== null ? <AnswerBox taskId={row.task_id} /> : null}
      </span>
      <span className="wf-actions">{row.kind === "pull_request" && row.task_id !== null ? <MergeButton taskId={row.task_id} onMerged={() => setMerged(true)} /> : null}<Actions row={row} external={external} href={href} />{isDismissible(row.id) ? (row.not_wanted === true ? <Button onClick={() => void onMark(row.id, row.title, false)}>Undo</Button> : <Button onClick={() => void onMark(row.id, row.title, true)}>Not wanted</Button>) : null}</span>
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
