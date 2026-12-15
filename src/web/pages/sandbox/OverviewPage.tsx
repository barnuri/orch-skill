import { useQuery } from "@tanstack/react-query";
import { hostQueryKey, selectedHostSnapshot } from "../../api/hosts";
import { sharedFoldersApi } from "../../api/sandbox";
import { Button, Chip, EmptyState, PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { fmtTime, fmtTokens, rel } from "../../lib/format";
import { POLL_MS } from "../../lib/constants";
import { type DispatcherStatus, failingChecks, readDispatcherReport, useDispatcherStatus } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";
import { needsTotal } from "./NeedsYouTab";
import { tasksHash, EMPTY_FILTERS } from "./task-filters";
import { useSandboxRepos } from "./use-sandbox-repos";
import { useSandboxOverview } from "./use-overview";
import type { SandboxOverview } from "../../../shared/dto/sandbox";
import "./sandbox.css";
import "./overview.css";

const filtered = (patch: Partial<typeof EMPTY_FILTERS>): string => tasksHash("tasks", { ...EMPTY_FILTERS, ...patch });

/** The Sandbox home: status, the last 7 days and the guardrails. Live work and what needs the owner moved to the Tasks page. Real data only. */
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
        <Fact label="Queue" value={queued === null ? "—" : String(queued)} href={filtered({ state: "queued" })} />
        <Fact label="Workers" value={running === null || overview === null ? "—" : `${running} of ${overview.worker_limit}`} href={filtered({ state: "running" })} />
        {overview === null ? null : <Fact label="Failed" value={String(overview.needs_you.failed.length)} href={filtered({ state: "failed" })} />}
        {overview === null || needsTotal(overview) === 0 ? null : <a className="ov-attention" href="#/sandbox/tasks/needs"><Chip status="blocked-user">{needsTotal(overview)} need you</Chip></a>}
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

function Fact({ label, value, title, href }: { readonly label: string; readonly value: string; readonly title?: string | undefined; readonly href?: string | undefined }) {
  const body = <><span className="sbx-key">{label}</span> <strong>{value}</strong></>;
  return href === undefined ? <span className="ov-fact" title={title}>{body}</span> : <a className="ov-fact ov-fact-link" href={href} title={title ?? `Show ${label.toLowerCase()} tasks`}>{body}</a>;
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
            {week.repos.map((repo) => <li key={repo.repo}><a href={filtered({ repo: repo.repo })}>{repo.repo}</a><strong>{repo.tasks}</strong></li>)}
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
  return (
    <div className="sbx-card ov-footer">
      <span className="sbx-muted">Ask a read-only question about your code, or hand a change to the sandbox.</span>
      <a className="btn primary" href="#/sandbox/chat">Start a chat</a>
      <a className="btn" href="#/sandbox/tasks">New task</a>
    </div>
  );
}
