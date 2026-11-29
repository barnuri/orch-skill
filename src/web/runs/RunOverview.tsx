import { useMemo, useState } from "react";
import type { SessionOverviewModel } from "../../shared/overview";
import { buildSessionOverview, isOpenPull } from "../../shared/overview";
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

const number = (value: number | null): string => (value === null ? "—" : value.toLocaleString("en-US"));
const money = (value: number | null): string => (value === null ? "—" : `$${value.toFixed(2)}`);
const date = (value: string | null): string => (value ? value.replace("T", " ").replace("Z", " UTC") : "—");
const stateClass = (value: string): string =>
  /done|success|passed|deployed|merged/i.test(value)
    ? "ok"
    : /error|failed|cancel/i.test(value)
      ? "error"
      : /running|waiting|pending/i.test(value)
        ? "live"
        : "neutral";

function RepoLink({ repo, children }: { repo: SessionOverviewModel["repos"][number]; children?: React.ReactNode }) {
  return repo.url ? <a href={repo.url} target="_blank" rel="noopener" title={repo.path ?? undefined}>{children ?? repo.displayName}</a> : <span>{children ?? repo.displayName}</span>;
}

type SummaryPull = SessionOverviewModel["summary"]["pullRequests"][number];
function PullRequestGroups({ pulls, repo, directCommits = [], repos = [] }: { pulls: Array<SessionOverviewModel["repos"][number]["pullRequests"][number] | SummaryPull>; repo?: SessionOverviewModel["repos"][number]; directCommits?: SessionOverviewModel["summary"]["directCommits"]; repos?: SessionOverviewModel["repos"] }) {
  const open = pulls.filter(isOpenPull);
  const merged = pulls.filter((pull) => /merged/i.test(pull.state ?? ""));
  const closed = pulls.filter((pull) => /closed/i.test(pull.state ?? ""));
  const repoFor = (pull: typeof pulls[number]): SessionOverviewModel["repos"][number] | undefined => repo ?? ("repo" in pull ? repos.find((item) => item.name === pull.repo) : undefined);
  const groups = [
    { label: "Open", rows: open, empty: "No open pull requests." },
    { label: "Merged", rows: merged, empty: "No merged pull requests." },
    { label: "Closed", rows: closed, empty: "No closed pull requests." },
  ];
  return (
    <>
      {groups.map((group) => <div className="session-pull-group" key={group.label}>
        <h4>{group.label} <span>({group.rows.length})</span></h4>
        {group.rows.length === 0 ? <p className="session-empty">{group.empty}</p> : group.rows.map((pull) => <PullRequest key={pull.url} pull={pull} repo={repoFor(pull)} />)}
      </div>)}
      <div className="session-pull-group">
        <h4>Direct commits <span>({directCommits.length})</span></h4>
        {directCommits.length === 0 ? <p className="session-empty">No direct commits.</p> : directCommits.map((commit) => <DirectCommit key={commit.sha} commit={commit} repo={repos.find((item) => item.name === commit.repo)} />)}
      </div>
    </>
  );
}

function DirectCommit({ commit, repo }: { commit: SessionOverviewModel["summary"]["directCommits"][number]; repo?: SessionOverviewModel["repos"][number] }) {
  return <div className="session-direct-commit">{repo ? <><span className="session-pull-repo"><RepoLink repo={repo} /></span> - </> : null}<a href={commit.url} target="_blank" rel="noopener"><code>{commit.sha.slice(0, 8)}</code> {commit.subject}</a></div>;
}

function PullRequest({ pull, repo }: { pull: SessionOverviewModel["repos"][number]["pullRequests"][number]; repo?: SessionOverviewModel["repos"][number] }) {
  const label = pull.number && pull.title?.trim() ? `#${pull.number} ${pull.title.trim()}` : pull.number ? `#${pull.number}` : pull.title?.trim() || pull.branch?.trim() || pull.url;
  return (
    <div className="session-pull">
      {repo ? <><span className="session-pull-repo"><RepoLink repo={repo} /></span> - </> : null}
      <a href={pull.url} target="_blank" rel="noopener">
        {label}
      </a>
      <div className="session-badges">
        {[pull.state ?? "unknown", `CI ${pull.ci ?? "unknown"}`, `deploy ${pull.deploy ?? "unknown"}`].map((state) => (
          <span key={state} className={`session-badge ${stateClass(state)}`}>
            {state}
          </span>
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
          <h2><RepoLink repo={repo} /></h2>
          {repo.path && repo.path !== repo.displayName ? <p className="session-repo-path" title={repo.path}>{repo.path}</p> : null}
        </div>
        <div className="session-repo-metrics">
          <strong>{money(repo.usage.usd)}</strong>
          <span>{number(repo.usage.tokens)} tokens</span>
          <span>
            {repo.commits.length} commits · {repo.pullRequests.length} PRs
          </span>
        </div>
      </header>
      <div className="session-repo-section">
        <h3>
          Default branch commits <span className="session-branch">{repo.defaultBranch ?? "unknown"}</span>
        </h3>
        {repo.commits.length === 0 ? (
          <p className="session-empty">No session commits.</p>
        ) : (
          repo.commits.map((commit) => (
            <div className="session-commit" key={`${commit.sha}-${commit.subject}`}>
              <code>{commit.sha.slice(0, 8)}</code>
              <span>{commit.subject}</span>
            </div>
          ))
        )}
      </div>
      <div className="session-repo-section">
        <h3>Pull requests</h3>
        <PullRequestGroups pulls={repo.pullRequests} repo={repo} directCommits={repo.directCommits.flatMap((commit) => commit.url ? [{ ...commit, repo: repo.name, displayRepo: repo.displayName, url: commit.url }] : [])} repos={[repo]} />
      </div>
    </article>
  );
}

export function OverviewSections({ overview }: { overview: RunOverview }) {
  const model = useMemo(() => buildSessionOverview(overview.session_facts), [overview.session_facts]);
  return (
    <div className="session-overview" id="top">
      <div className="session-overview-header">
        <div className="session-topline">session ledger / {model.id}</div>
        <h1>{model.title}</h1>
        <p className="session-lede">
          {model.description ?? "Session activity, repository delivery, and reported usage."}
        </p>
      </div>
      <section className="session-summary-block" aria-labelledby="overview-headline">
        <p className="session-summary-headline" id="overview-headline">
          {model.summary.headline}
        </p>
        <div className="session-summary">
          {model.summary.stats.map((stat) => (
            <div key={stat.label}>
              <span>{stat.label}</span>
              <strong className={stat.label === "Status" ? `session-status ${stateClass(model.status)}` : undefined}>
                {stat.value}
              </strong>
            </div>
          ))}
        </div>
        {model.summary.pullRequests.length + model.summary.directCommits.length > 0 ? (
          <div className="session-summary-pulls">
            <h2>Changes</h2>
            <PullRequestGroups pulls={model.summary.pullRequests} directCommits={model.summary.directCommits} repos={model.repos} />
          </div>
        ) : null}
        <div className="session-attention-block">
          <h2>Attention</h2>
          <ol>
            {model.summary.attention.length === 0 ? (
              <li className="session-attention-empty">No attention items.</li>
            ) : (
              model.summary.attention.map((item) => (
                <li key={`${item.kind}-${item.href}-${item.label}`} className={`session-attention-item ${item.kind}`}>
                  <a href={item.href} target={item.href.startsWith("http") ? "_blank" : undefined} rel={item.href.startsWith("http") ? "noopener" : undefined}>
                    <strong>{item.label}</strong>
                    <span>{item.detail}</span>
                  </a>
                </li>
              ))
            )}
          </ol>
        </div>
      </section>
      <nav className="session-jump-nav" aria-label="Overview sections">
        {model.summary.sections.map((section) => (
          <a key={section.id} href={section.href}>
            <span>{section.label}</span>
            <strong>{section.count}</strong>
          </a>
        ))}
      </nav>
      <section className="session-section" aria-labelledby="repos">
        <div className="session-section-title">
          <h2 id="repos">Repos</h2>
          <div>
            <span>{model.totals.commits} default-branch commits</span>
            <a className="session-back-top" href="#top">
              Back to top
            </a>
          </div>
        </div>
        <div className="session-repos">
          {model.repos.length === 0 ? (
            <p className="session-empty">No repositories were recorded.</p>
          ) : (
            model.repos.map((repo) => <RepoCard key={repo.name} repo={repo} />)
          )}
        </div>
      </section>
      <section className="session-section session-ledger">
        <div className="session-panel">
          <div className="session-section-title">
            <h2 id="skills">Skills</h2>
            <div>
              <span>{model.skills.length} distinct skills · {model.skills.reduce((total, skill) => total + skill.loads, 0)} total uses</span>
              <a className="session-back-top" href="#top">
                Back to top
              </a>
            </div>
          </div>
          <div className="session-skills">
            {model.skills.length === 0 ? (
              <p className="session-empty">No skill loads were recorded.</p>
            ) : (
              model.skills.map((skill) => (
                <div key={skill.name}>
                  <span>{skill.name}</span>
                  <strong>{skill.loads}</strong>
                </div>
              ))
            )}
          </div>
        </div>
        <div className="session-panel">
          <div className="session-section-title">
            <h2 id="stalled">Stalled</h2>
            <div>
              <span>{model.stalled.length + model.waiting.length} items</span>
              <a className="session-back-top" href="#top">
                Back to top
              </a>
            </div>
          </div>
          {model.stalled.length === 0 && model.waiting.length === 0 ? (
            <p className="session-empty">No stalled or waiting work.</p>
          ) : (
            <>
              {model.stalled.map((item, index) => (
                <div
                  id={`stalled-${index + 1}`}
                  key={`stalled-${item.label}-${index}`}
                  className="session-attention error"
                >
                  <strong>Stalled</strong>
                  <span>
                    {item.label} — {item.reason}
                  </span>
                </div>
              ))}
              {model.waiting.map((item, index) => (
                <div
                  id={`waiting-${index + 1}`}
                  key={`waiting-${item.label}-${index}`}
                  className="session-attention live"
                >
                  <strong>Waiting</strong>
                  <span>
                    {item.label} — {item.reason}
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      </section>
      <section className="session-section session-panel">
        <div className="session-section-title">
          <h2 id="model-usage">Model usage</h2>
          <div>
            <span>reported cost bars</span>
            <a className="session-back-top" href="#top">
              Back to top
            </a>
          </div>
        </div>
        {model.totals.usage.models.length === 0 ? (
          <p className="session-empty">No model usage was reported.</p>
        ) : (
          model.totals.usage.models.map((row) => (
            <div className="session-model-row" key={row.name}>
              <span className="session-model-name">{row.name}</span>
              <span className="session-cost-bar">
                <span style={{ width: `${Math.max(2, (row.costShare ?? 0) * 100)}%` }} />
              </span>
              <span>{money(row.usd)}</span>
              <span className="muted">{number(row.tokens)} tok</span>
            </div>
          ))
        )}
      </section>
      <section className="session-section" aria-labelledby="timeline">
        <div className="session-section-title">
          <h2 id="timeline">Timeline</h2>
          <div>
            <span>{model.timeline.length} activities</span>
            <a className="session-back-top" href="#top">
              Back to top
            </a>
          </div>
        </div>
        <ol className="session-timeline">
          {model.timeline.length === 0 ? (
            <li>
              <div className="session-empty">No activity was recorded.</div>
            </li>
          ) : (
            model.timeline.map((event) => (
              <li key={`${event.at}-${event.title}`}>
                <time>{date(event.at)}</time>
                <span className="session-dot" />
                <div>
                  <strong>{event.title}</strong>
                  <p>{event.detail ?? event.kind}</p>
                </div>
              </li>
            ))
          )}
        </ol>
      </section>
      <section className="session-section" aria-labelledby="questions">
        <div className="session-section-title">
          <h2 id="questions">Q&A</h2>
          <div>
            <span>{model.questions.length} pairs</span>
            <a className="session-back-top" href="#top">
              Back to top
            </a>
          </div>
        </div>
        {model.questions.length === 0 ? (
          <p className="session-empty">No questions were recorded.</p>
        ) : (
          model.questions.map((pair, index) => (
            <article
              id={`question-${index + 1}`}
              className="session-question"
              key={`${pair.question}-${pair.askedAt ?? ""}`}
            >
              <div>
                <span className="session-q">Q</span>
                <p>{pair.question}</p>
              </div>
              <div>
                <span className="session-a">A</span>
                <p>{pair.answer ?? "Waiting for an answer."}</p>
              </div>
            </article>
          ))
        )}
      </section>
      <footer className="session-footer">
        {model.build ? (
          <>
            orch {model.build.sha.slice(0, 7)} · deployed {date(model.build.deployedAt)} · generated {date(model.generatedAt)}
          </>
        ) : (
          <>Generated {date(model.generatedAt)}</>
        )}
        <br />
        Started {date(model.startedAt)} · Finished {date(model.finishedAt)} · Costs are reported harness values, not estimates.
      </footer>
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
        <a className="overview-page" href={overviewPageHref(runId)} target="_blank" rel="noopener">
          open ↗
        </a>
        {expanded ? (
          <button
            type="button"
            className="btn overview-refresh"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? "Loading…" : "Refresh"}
          </button>
        ) : null}
      </h2>
      {expanded ? (
        query.data ? (
          <OverviewSections overview={query.data} />
        ) : query.isError ? (
          <div
            className="notice"
            role="alert"
          >{`Could not load the overview: ${query.error instanceof Error ? query.error.message : "request failed"}`}</div>
        ) : (
          <p className="muted">Loading overview…</p>
        )
      ) : null}
    </section>
  );
}
