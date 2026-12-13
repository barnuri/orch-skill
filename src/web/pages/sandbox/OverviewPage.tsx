import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { hostQueryKey, selectedHostSnapshot } from "../../api/hosts";
import { sharedFoldersApi, sandboxApi } from "../../api/sandbox";
import { describeFailure, type NonOk } from "../../api/result";
import { Button, Chip, EmptyState, PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { fmtDur, fmtTime, fmtTokens, rel } from "../../lib/format";
import { POLL_MS } from "../../lib/constants";
import { type DispatcherStatus, failingChecks, readDispatcherReport, useDispatcherStatus } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";
import { safeLink, shortModel, STATE_PALETTE } from "./task-view";
import { useSandboxRepos } from "./use-sandbox-repos";
import { useSandboxOverview } from "./use-overview";
import type { SandboxOverview } from "../../../shared/dto/sandbox";
import "./sandbox.css";
import "./overview.css";

const SHOWN = 4;
const taskHash = (id: string): string => `#/sandbox/tasks?task=${encodeURIComponent(id)}`;

/** The Sandbox home: status, what needs the owner, live work, the last 7 days and the guardrails. Real data only. */
export function OverviewPage() {
  const status = useDispatcherStatus();
  const overview = useSandboxOverview();
  const host = selectedHostSnapshot();
  return (
    <div className="sbx-page ov-page">
      <PageHead title="Sandbox overview" subtitle={`What the agent sandbox on ${host.name} is doing and what needs you.`} />
      <StatusStrip status={status} overview={overview.data} />
      {overview.state === "loading" ? <PageLoader label="Loading the overview…" onRetry={overview.refetch} /> : null}
      {overview.state === "error" ? (
        <div className="page-error" role="alert">
          <h2>The overview is unavailable</h2>
          <p className="muted">{overview.message}</p>
          <Button onClick={overview.refetch}>Retry</Button>
        </div>
      ) : null}
      {overview.data === null ? null : <OverviewBody data={overview.data} />}
      <Footer />
    </div>
  );
}

function OverviewBody({ data }: { readonly data: SandboxOverview }) {
  return (
    <>
      <NeedsYou data={data} />
      <LiveWork data={data} />
      <div className="ov-two">
        <Week data={data} />
        <Guardrails data={data} />
      </div>
    </>
  );
}

function StatusStrip({ status, overview }: { readonly status: DispatcherStatus; readonly overview: SandboxOverview | null }) {
  const report = readDispatcherReport(status.metrics);
  const checks = failingChecks(status);
  const up = status.state === "ready" && status.health !== "error";
  const queued = report.queue?.queued ?? null;
  const running = overview?.running.filter((task) => task.state === "running").length ?? report.queue?.running ?? null;
  return (
    <section className="sbx-card ov-strip" aria-label="Status">
      <div className="ov-strip-row">
        <Chip status={up ? "done" : status.state === "loading" ? "skipped" : "error"}>{up ? "Dispatcher up" : status.state === "loading" ? "Checking" : "Dispatcher down"}</Chip>
        <Fact label="Worker image" value={report.image === null ? "not reported" : report.image.split(":").pop() ?? report.image} title={report.image ?? undefined} />
        <Fact label="Updated" value={status.checkedAt === null ? "—" : rel(status.checkedAt)} title={status.checkedAt === null ? undefined : fmtTime(status.checkedAt)} />
        <Fact label="Queue" value={queued === null ? "—" : String(queued)} />
        <Fact label="Workers" value={running === null || overview === null ? "—" : `${running} of ${overview.worker_limit}`} />
        {checks.length === 0 ? null : <a className="ov-attention" href="#/sandbox/setup"><Chip status="error">Needs attention: {checks.length}</Chip></a>}
      </div>
      {checks.length === 0 ? null : (
        <ul className="sbx-checks" aria-label="Failing checks">
          {checks.map((check) => (
            <li key={`${check.name}-${check.detail}`}><strong>{check.name}</strong> {check.detail}<span className="sbx-fix">Fix: {check.fix}</span></li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Fact({ label, value, title }: { readonly label: string; readonly value: string; readonly title?: string | undefined }) {
  return <span className="ov-fact" title={title}><span className="sbx-key">{label}</span> <strong>{value}</strong></span>;
}

function NeedsYou({ data }: { readonly data: SandboxOverview }) {
  const { pull_requests: prs, failed, chats } = data.needs_you;
  const total = prs.length + failed.length + chats.length;
  const [showAll, setShowAll] = useState(false);
  const hidden = [prs, failed, chats].reduce((sum, list) => sum + Math.max(0, list.length - SHOWN), 0);
  return (
    <SetupCard title="Needs you" hint="Pull requests to review, failed tasks and chats waiting for an answer." aside={total === 0 ? null : <Chip status="blocked-user">{total}</Chip>}>
      {total === 0 ? <EmptyState title="Nothing waits for you">No open pull request, failed task or unanswered chat.</EmptyState> : (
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
      )}
      {hidden > 0 ? <Button onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer" : `Show ${hidden} more`}</Button> : null}
    </SetupCard>
  );
}

function FailedRow({ task }: { readonly task: SandboxOverview["needs_you"]["failed"][number] }) {
  const push = useToast();
  const [busy, setBusy] = useState(false);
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
    </li>
  );
}

function LiveWork({ data }: { readonly data: SandboxOverview }) {
  return (
    <SetupCard title="Live work" hint="Tasks that run or wait for the worker.">
      {data.running.length === 0 ? <EmptyState title="No task is running">Create a task and it appears here while it runs.</EmptyState> : (
        <div className="ov-cards">
          {data.running.map((task) => (
            <article className="ov-task" key={task.task_id}>
              <header><strong>{task.title}</strong><Chip status={STATE_PALETTE[task.state]}>{task.state}</Chip></header>
              <ul className="sbx-rows">
                {task.repos.map((repo) => <li key={repo.repo}><span>{repo.repo}</span><Chip status={STATE_PALETTE[repo.state]}>{repo.state}</Chip></li>)}
              </ul>
              <p className="sbx-line sbx-muted">
                <span>{task.started === null ? "waiting to start" : `running ${fmtDur(task.started)}`}</span>
                <span className="mono">{shortModel(task.model)}</span>
                <Chip status={task.policy === "no-train" ? "done" : "skipped"}>{task.policy === "no-train" ? "no-train" : "may train"}</Chip>
              </p>
              <a href={taskHash(task.task_id)}>Follow the live events</a>
            </article>
          ))}
        </div>
      )}
    </SetupCard>
  );
}

function Week({ data }: { readonly data: SandboxOverview }) {
  const { week } = data;
  const max = Math.max(1, ...week.days.map((day) => day.tasks));
  return (
    <SetupCard title="Last 7 days" hint="Tasks per day in your time zone.">
      {week.tasks === 0 ? <EmptyState title="No task in the last 7 days">Numbers appear after the first task.</EmptyState> : (
        <>
          <dl className="sbx-stats" aria-label="Week summary">
            <div className="sbx-stat"><dt>Tasks</dt><dd>{week.tasks}</dd></div>
            <div className="sbx-stat"><dt>Success rate</dt><dd>{week.success_rate === null ? "—" : `${Math.round(week.success_rate * 100)}%`}</dd></div>
            <div className="sbx-stat"><dt>Median to PR</dt><dd>{week.median_minutes_to_pr === null ? "—" : `${Math.round(week.median_minutes_to_pr)} min`}</dd></div>
          </dl>
          <ol className="ov-bars" aria-label="Tasks per day">
            {week.days.map((day) => (
              <li key={day.date} title={`${day.date}: ${day.tasks} tasks, ${fmtTokens(day.tokens_in + day.tokens_out)}`}>
                <span className="ov-bar-box"><span className="ov-bar" style={{ height: `${(day.tasks / max) * 100}%` }} data-empty={day.tasks === 0} /></span>
                <span className="ov-bar-n">{day.tasks}</span>
                <span className="ov-bar-d">{day.date.slice(5)}</span>
                <span className="ov-bar-t sbx-muted">{day.tokens_in + day.tokens_out === 0 ? "—" : fmtTokens(day.tokens_in + day.tokens_out)}</span>
              </li>
            ))}
          </ol>
          <ul className="sbx-rows" aria-label="Tasks per repository">
            {week.repos.map((repo) => <li key={repo.repo}><span>{repo.repo}</span><strong>{repo.tasks}</strong></li>)}
          </ul>
        </>
      )}
    </SetupCard>
  );
}

function Guardrails({ data }: { readonly data: SandboxOverview }) {
  const status = useDispatcherStatus();
  const report = readDispatcherReport(status.metrics);
  const repos = useSandboxRepos();
  const folders = useQuery({
    queryKey: [`${hostQueryKey()}:overview-folders`],
    queryFn: async () => {
      const reply = await sharedFoldersApi.list();
      if (reply.kind !== "ok") throw new Error(reply.kind === "failed" ? reply.message : "rejected");
      return reply.body.folders;
    },
    refetchInterval: POLL_MS,
  });
  const noTrain = repos.repos.filter((repo) => repo.privacy === "no-train").length;
  return (
    <SetupCard title="Guardrails" hint="What the sandbox may reach and what it never does." aside={<a href="#/sandbox/setup">Change in Setup</a>}>
      <p className="sbx-line"><span className="sbx-key">Egress</span> {report.egress === null ? <span className="sbx-muted">not reported</span> : <Chip status={report.egress.mode === "open" ? "skipped" : "done"}>{report.egress.mode === "open" ? "open mode" : "allow-list mode"}</Chip>}</p>
      <p className="sbx-line"><span className="sbx-key">Repositories</span> {repos.state === "ready" ? `${noTrain} no-train, ${repos.repos.length - noTrain} may train` : <span className="sbx-muted">{repos.state === "loading" ? "loading" : "not available"}</span>}</p>
      <p className="sbx-line"><span className="sbx-key">Shared folders</span> {folders.data === undefined ? <span className="sbx-muted">{folders.isError ? "not available" : "loading"}</span> : folders.data.length === 0 ? "none" : folders.data.map((folder) => folder.name).join(", ")}</p>
      <dl className="sbx-stats" aria-label="Pull requests">
        <div className="sbx-stat"><dt>PRs opened</dt><dd>{data.pull_requests.opened}</dd></div>
        <div className="sbx-stat"><dt>PRs merged by the sandbox</dt><dd>{data.pull_requests.merged_by_sandbox}</dd></div>
      </dl>
      <p className="sbx-muted">The sandbox never merges. You review and merge every pull request.</p>
    </SetupCard>
  );
}

function Footer() {
  const [text, setText] = useState("");
  const start = (event: FormEvent): void => {
    event.preventDefault();
    const question = text.trim();
    window.location.hash = question === "" ? "#/sandbox/chat" : `#/sandbox/chat?q=${encodeURIComponent(question)}`;
  };
  return (
    <form className="sbx-card ov-footer" onSubmit={start} aria-label="Start work">
      <input aria-label="Start a chat" placeholder="Ask a read-only question about a repository" value={text} onChange={(event) => setText(event.target.value)} />
      <Button type="submit" variant="primary">Start a chat</Button>
      <a className="btn" href="#/sandbox/tasks">New task</a>
    </form>
  );
}
