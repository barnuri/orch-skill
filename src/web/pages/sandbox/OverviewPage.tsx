import { PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { Button, Chip, EmptyState } from "../../components";
import { selectedHostSnapshot } from "../../api/hosts";
import { fmtTime, fmtTokens, rel } from "../../lib/format";
import { type DispatcherStatus, failingChecks, readDispatcherReport, useDispatcherStatus } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";
import { EMPTY_FILTERS, tasksHash } from "./task-filters";
import { STAT_LINKS, weekStartDay } from "./results-view";
import { useBudget } from "./use-budget";
import { useSandboxOverview } from "./use-overview";
import { useSandboxResults } from "./use-results";
import { ShowTestToggle } from "./ShowTestToggle";
import type { SandboxOverview } from "../../../shared/dto/sandbox";
import "./sandbox.css";
import "./overview.css";

/** The Sandbox home: the last 7 days and a row of live counts, each one a link. Real data only. */
export function OverviewPage() {
  const status = useDispatcherStatus();
  const overview = useSandboxOverview();
  const host = selectedHostSnapshot();
  return (
    <div className="sbx-page ov-page">
      <PageHead title="Sandbox overview" subtitle={`What the agent sandbox on ${host.name} did this week and what is live now.`} />
      <ShowTestToggle hidden={overview.data?.hidden?.test_repo_tasks ?? null} />
      <StatusStrip status={status} overview={overview.data} />
      {overview.state === "loading" ? <PageLoader label="Loading the overview…" onRetry={overview.refetch} /> : null}
      {overview.state === "error" ? (
        <div className="page-error" role="alert">
          <h2>The overview is unavailable</h2>
          <p className="muted">{overview.message}</p>
          <Button onClick={overview.refetch}>Retry</Button>
        </div>
      ) : null}
      {overview.data === null ? null : <Week data={overview.data} />}
      <Footer />
    </div>
  );
}

interface StatItem {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly href: string;
  readonly tone?: "error";
  readonly title?: string;
}

/** Running, queued, waiting for quota, failed today, PRs this week, needs you, serving now. Each links to its filtered view. */
function StatusStrip({ status, overview }: { readonly status: DispatcherStatus; readonly overview: SandboxOverview | null }) {
  const report = readDispatcherReport(status.metrics);
  const checks = failingChecks(status);
  const { budget } = useBudget();
  const opened = useSandboxResults({ kind: "prs", filters: { repo: null, source: null, from: weekStartDay(new Date()), to: null, q: "", test: "all" } });
  const up = status.state === "ready" && status.health !== "error";
  const num = (value: number | null | undefined): string => (value === null || value === undefined ? "—" : String(value));
  const running = overview?.running.filter((task) => task.state === "running").length ?? report.queue?.running ?? null;
  const queued = overview?.running.filter((task) => task.state === "queued").length ?? report.queue?.queued ?? null;
  const waiting = budget?.waiting.length ?? null;
  const today = new Date().toISOString().slice(0, 10);
  const failedToday = overview === null ? null : overview.needs_you.failed.filter((task) => task.updated.slice(0, 10) === today).length;
  const needs = overview === null ? null : overview.needs_you.pull_requests.length + overview.needs_you.failed.length + overview.needs_you.chats.length;
  const serving = budget === null ? null : budget.sources.filter((source) => source.serving_now).map((source) => source.label);
  const items: readonly StatItem[] = [
    { key: "running", label: "Running", value: num(running), href: STAT_LINKS.running },
    { key: "workers", label: "Workers", value: running === null || overview === null ? "—" : `${running} of ${overview.worker_limit}`, href: "#/sandbox/setup", ...(overview?.capacity ? { title: overview.capacity.reason } : {}) },
    { key: "queued", label: "Queued", value: num(queued), href: STAT_LINKS.queued },
    { key: "waiting", label: "Waiting for quota", value: num(waiting), href: STAT_LINKS.waiting },
    { key: "failed", label: "Failed today", value: num(failedToday), href: STAT_LINKS.failed, ...(failedToday === null || failedToday === 0 ? {} : { tone: "error" as const }) },
    { key: "prs", label: "PRs opened this week", value: opened.first === null ? "—" : String(opened.first.counts.prs + opened.first.counts.commits + opened.first.counts.closed), href: "#/sandbox/results" },
    { key: "needs", label: "Need you", value: num(needs), href: STAT_LINKS.needs },
    { key: "free-models", label: "Free models usable", value: budget?.natives ? `${budget.natives.usable} of ${budget.natives.total}` : "—", href: "#/sandbox/setup" },
    { key: "serving", label: "Serving now", value: serving === null ? "—" : serving.length === 0 ? "none" : serving.join(", "), href: "#/sandbox/setup" },
  ];
  return (
    <section className="sbx-card ov-strip" aria-label="Status">
      <div className="ov-strip-row">
        <Chip status={up ? "done" : status.state === "loading" ? "skipped" : "error"}>{up ? "Dispatcher up" : status.state === "loading" ? "Checking" : "Dispatcher down"}</Chip>
        <span className="ov-fact" title={status.checkedAt === null ? undefined : fmtTime(status.checkedAt)}><span className="sbx-key">Updated</span> <strong>{status.checkedAt === null ? "—" : rel(status.checkedAt)}</strong></span>
        {checks.length === 0 ? null : <a className="ov-attention" href="#/sandbox/setup"><Chip status="error">Needs attention: {checks.length}</Chip></a>}
      </div>
      <ul className="ov-stats" aria-label="Live counts">
        {items.map((item) => (
          <li key={item.key} data-tone={item.tone}>
            <a href={item.href} title={item.title}><span className="sbx-key">{item.label}</span><strong>{item.value}</strong></a>
          </li>
        ))}
      </ul>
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
            {week.repos.map((repo) => <li key={repo.repo}><a href={tasksHash("tasks", { ...EMPTY_FILTERS, repo: repo.repo })}>{repo.repo}</a><strong>{repo.tasks}</strong></li>)}
          </ul>
        </>
      )}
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
