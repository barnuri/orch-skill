import { useMemo, useState } from "react";
import type { SessionOverviewModel } from "../../shared/overview";
import { buildSessionOverview } from "../../shared/overview";
import type { RunOverview } from "../../shared/types/run-overview";
import { API_BASE } from "../lib/constants";
import { useRunOverview } from "./queries";

export const OVERVIEW_OPEN_KEY: string = "orch.run.overview.open";

export function overviewPageHref(runId: string): string {
  return `${API_BASE}/runs/${encodeURIComponent(runId)}/overview.html`;
}

function readOpen(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(OVERVIEW_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(OVERVIEW_OPEN_KEY, open ? "1" : "0");
    }
  } catch {
    // Storage can be blocked; the panel still toggles for this page view.
  }
}

const number = (value: number | null): string => value === null ? "—" : value.toLocaleString("en-US");
const money = (value: number | null): string => value === null ? "—" : `$${value.toFixed(2)}`;
const date = (value: string | null): string => value ? value.replace("T", " ").replace("Z", " UTC") : "—";
const stateClass = (value: string): string => /done|success|passed|deployed|merged/i.test(value)
  ? "ok"
  : /error|failed|cancel/i.test(value) ? "error" : /running|waiting|pending/i.test(value) ? "live" : "neutral";

function PullRequest({ pull }: { pull: SessionOverviewModel["repos"][number]["pullRequests"][number] }) {
  const label = pull.title || (pull.number ? `PR #${pull.number}` : pull.url);
  return (
    <div className="session-pull">
      <a href={pull.url} target="_blank" rel="noreferrer">{label}</a>
      <div className="session-badges">
        {[pull.state ?? "unknown", `CI ${pull.ci ?? "unknown"}`, `deploy ${pull.deploy ?? "unknown"}`].map((state) => (
          <span key={state} className={`session-badge ${stateClass(state)}`}>{state}</span>
        ))}
      </div>
    </div>
  );
}

function RepoCard({ repo }: { repo: SessionOverviewModel["repos"][number] }) {
  return (
    <article className="session-repo-card">
      <header>
        <div>
          <p className="session-eyebrow">repository</p>
          <h2>{repo.displayName}</h2>
          <p className="session-repo-path">{repo.path}</p>
        </div>
        <div className="session-repo-metrics">
          <strong>{money(repo.usage.usd)}</strong>
          <span>{number(repo.usage.tokens)} tokens</span>
          <span>{repo.commits.length} commits · {repo.pullRequests.length} PRs</span>
        </div>
      </header>
      <div className="session-repo-section">
        <h3>Default branch commits <span className="session-branch">{repo.defaultBranch ?? "unknown"}</span></h3>
        {repo.commits.length === 0 ? <p className="session-empty">No session commits.</p> : repo.commits.map((commit) => (
          <div className="session-commit" key={`${commit.sha}-${commit.subject}`}><code>{commit.sha.slice(0, 8)}</code><span>{commit.subject}</span></div>
        ))}
      </div>
      <div className="session-repo-section">
        <h3>Pull requests</h3>
        {repo.pullRequests.length === 0 ? <p className="session-empty">No pull requests.</p> : repo.pullRequests.map((pull) => <PullRequest key={pull.url} pull={pull} />)}
      </div>
    </article>
  );
}

export function OverviewSections({ overview }: { overview: RunOverview }) {
  const model = useMemo(() => buildSessionOverview(overview.session_facts), [overview.session_facts]);
  const attention = [
    ...model.stalled.map((item) => ({ kind: "Stalled", ...item, className: "error" })),
    ...model.waiting.map((item) => ({ kind: "Waiting", ...item, className: "live" })),
  ];
  return (
    <div className="session-overview">
      <header className="session-overview-header">
        <div className="session-topline">session ledger / {model.id}</div>
        <h1>{model.title}</h1>
        <p className="session-lede">{model.description ?? "Session activity, repository delivery, and reported usage."}</p>
      </header>
      <section className="session-summary" aria-label="Session totals">
        <div><span>Status</span><strong className={`session-status ${stateClass(model.status)}`}>{model.status}</strong></div>
        <div><span>Reported cost</span><strong>{money(model.totals.usage.usd)}</strong></div>
        <div><span>Tokens</span><strong>{number(model.totals.usage.tokens)}</strong></div>
        <div><span>Repositories</span><strong>{model.totals.repos}</strong></div>
        <div><span>Delivery</span><strong>{model.totals.commits} / {model.totals.pullRequests}</strong></div>
      </section>
      <section className="session-section">
        <div className="session-section-title"><h2>Repositories</h2><span>{model.totals.commits} session-only default-branch commits</span></div>
        <div className="session-repos">{model.repos.length === 0 ? <p className="session-empty">No repositories were recorded.</p> : model.repos.map((repo) => <RepoCard key={repo.name} repo={repo} />)}</div>
      </section>
      <section className="session-section session-ledger">
        <div className="session-panel"><h3>Skill loads</h3><div className="session-skills">
          {model.skills.length === 0 ? <p className="session-empty">No skill loads were recorded.</p> : model.skills.map((skill) => <div key={skill.name}><span>{skill.name}</span><strong>{skill.loads}</strong></div>)}
        </div></div>
        <div className="session-panel"><h3>Stalled and waiting</h3>
          {attention.length === 0 ? <p className="session-empty">No stalled or waiting work.</p> : attention.map((item, index) => <div key={`${item.kind}-${item.label}-${index}`} className={`session-attention ${item.className}`}><strong>{item.kind}</strong><span>{item.label} — {item.reason}</span></div>)}
        </div>
      </section>
      <section className="session-section session-panel">
        <div className="session-section-title"><h2>Model usage</h2><span>reported cost bars</span></div>
        {model.totals.usage.models.length === 0 ? <p className="session-empty">No model usage was reported.</p> : model.totals.usage.models.map((row) => (
          <div className="session-model-row" key={row.name}><span className="session-model-name">{row.name}</span><span className="session-cost-bar"><span style={{ width: `${Math.max(2, (row.costShare ?? 0) * 100)}%` }} /></span><span>{money(row.usd)}</span><span className="muted">{number(row.tokens)} tok</span></div>
        ))}
      </section>
      <section className="session-section">
        <div className="session-section-title"><h2>Timeline</h2><span>session activity</span></div>
        <ol className="session-timeline">{model.timeline.length === 0 ? <li><div className="session-empty">No activity was recorded.</div></li> : model.timeline.map((event) => (
          <li key={`${event.at}-${event.title}`}><time>{date(event.at)}</time><span className="session-dot" /><div><strong>{event.title}</strong><p>{event.detail ?? event.kind}</p></div></li>
        ))}</ol>
      </section>
      <section className="session-section">
        <div className="session-section-title"><h2>Questions and answers</h2><span>{model.questions.length} pairs</span></div>
        {model.questions.length === 0 ? <p className="session-empty">No questions were recorded.</p> : model.questions.map((pair) => (
          <article className="session-question" key={`${pair.question}-${pair.askedAt ?? ""}`}><div><span className="session-q">Q</span><p>{pair.question}</p></div><div><span className="session-a">A</span><p>{pair.answer ?? "Waiting for an answer."}</p></div></article>
        ))}
      </section>
      <footer className="session-footer">Generated {date(model.generatedAt)} · Started {date(model.startedAt)} · Finished {date(model.finishedAt)} · Costs are reported harness values, not estimates.</footer>
    </div>
  );
}

export function RunOverview({ runId }: { runId: string }) {
  const [expanded, setExpanded] = useState<boolean>(readOpen);
  const query = useRunOverview(runId, expanded);
  const toggle = () => {
    setExpanded((previous) => {
      writeOpen(!previous);
      return !previous;
    });
  };
  return (
    <section className="overview-panel" aria-label="Overview" data-expanded={expanded}>
      <h2>
        <button type="button" className="overview-toggle" aria-expanded={expanded} onClick={toggle}>
          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span> Overview
        </button>
        {expanded ? <><button type="button" className="btn overview-refresh" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Loading…" : "Refresh"}</button><a className="overview-page" href={overviewPageHref(runId)} target="_blank" rel="noreferrer">Open page</a></> : null}
      </h2>
      {expanded ? query.data ? <OverviewSections overview={query.data} /> : query.isError ? <div className="notice" role="alert">{`Could not load the overview: ${query.error instanceof Error ? query.error.message : "request failed"}`}</div> : <p className="muted">Loading overview…</p> : null}
    </section>
  );
}
