import { useEffect, useRef } from "react";
import { Button, EmptyState, PageHead, SearchField, Select } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { RESULT_KINDS_UI } from "./results-tabs";
import { ResultRow } from "./ResultRow";
import {
  EMPTY_RESULT_FILTERS,
  emptyMeaning,
  emptyTitle,
  hasActiveFilters,
  TAB_LABELS,
  resultsHash,
  type ResultsFilters,
} from "./results-view";
import { useResultsView, useSandboxResults } from "./use-results";
import { RESULTS_OLDER_TEXT } from "./sandbox-error";
import { rel } from "../../lib/format";
import "./sandbox.css";
import "./results.css";

const ANY = "";

/** What the sandbox produced: open pull requests, commits from merged ones and closed ones, each with its task or chat. */
export function ResultsPage() {
  const { view, go } = useResultsView();
  const data = useSandboxResults(view);
  const { filters } = view;
  const setFilters = (next: Partial<ResultsFilters>): void => go({ kind: view.kind, filters: { ...filters, ...next } });
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = sentinel.current;
    if (node === null || !data.hasMore || typeof IntersectionObserver === "undefined") return;
    const watcher = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) data.loadMore();
    });
    watcher.observe(node);
    return () => watcher.disconnect();
  }, [data.hasMore, data.loadMore]);
  const items = data.pages.flatMap((page) => page.items);
  const filtered = hasActiveFilters(filters);
  const counts = data.first?.counts;
  const options = (values: readonly string[], any: string) => [
    { value: ANY, label: any },
    ...values.map((value) => ({ value, label: value })),
  ];
  return (
    <div className="sbx-page rs-page">
      <PageHead
        title="Results"
        subtitle="Pull requests the sandbox opened, what you merged from them and what was closed."
        toolbar={
          <Button onClick={data.refresh} disabled={data.refreshing}>
            {data.refreshing ? "Refreshing…" : "Refresh"}
          </Button>
        }
      />
      <div className="rs-tabs" role="tablist" aria-label="Results">
        {RESULT_KINDS_UI.map((kind) => (
          <a
            key={kind}
            role="tab"
            aria-selected={view.kind === kind}
            className="rs-tab"
            href={resultsHash({ kind, filters })}
            onClick={(event) => {
              event.preventDefault();
              go({ kind, filters }, true);
            }}
          >
            {TAB_LABELS[kind]}
            <span className="rs-count">{counts === undefined ? "—" : counts[kind]}</span>
          </a>
        ))}
      </div>
      <div className="rs-filters" role="search" aria-label="Filter results">
        <Select
          aria-label="Repository"
          value={filters.repo ?? ANY}
          options={options(data.first?.repos ?? [], "All repositories")}
          onChange={(value) => setFilters({ repo: value === ANY ? null : value })}
        />
        <Select
          aria-label="Source"
          value={filters.source ?? ANY}
          options={options(data.first?.sources ?? [], "All sources")}
          onChange={(value) => setFilters({ source: value === ANY ? null : value })}
        />
        <Select
          aria-label="Test repos"
          value={filters.test}
          options={[{ value: "all", label: "Test repos: shown" }, { value: "hide", label: "Test repos: hidden" }, { value: "only", label: "Test repos only" }]}
          onChange={(value) => setFilters({ test: value === "only" || value === "hide" ? value : "all" })}
        />
        <label className="rs-date">
          <span className="sbx-key">From</span>
          <input
            type="date"
            value={filters.from ?? ""}
            onChange={(event) => setFilters({ from: event.target.value === "" ? null : event.target.value })}
          />
        </label>
        <label className="rs-date">
          <span className="sbx-key">To</span>
          <input
            type="date"
            value={filters.to ?? ""}
            onChange={(event) => setFilters({ to: event.target.value === "" ? null : event.target.value })}
          />
        </label>
        <SearchField
          label="Search results"
          placeholder="Search title, branch, repo"
          value={filters.q}
          onChange={(q) => setFilters({ q })}
        />
        {filtered ? (
          <Button onClick={() => go({ kind: view.kind, filters: EMPTY_RESULT_FILTERS })}>Clear filters</Button>
        ) : null}
      </div>
      {data.first !== null && data.first.unreadable > 0 ? (
        <p className="rs-note" role="status">
          {data.first.unreadable} pull {data.first.unreadable === 1 ? "request" : "requests"} could not be read from
          GitHub and {data.first.unreadable === 1 ? "is" : "are"} not listed. Refresh to try again.
        </p>
      ) : null}
      {data.loading ? <PageLoader label="Loading results…" onRetry={data.refresh} /> : null}
      {data.error === null ? null : (
        <div className="page-error" role="alert">
          <h2>Results are unavailable</h2>
          <p className="muted">{data.error}</p>
          {data.error === RESULTS_OLDER_TEXT ? (
            <a className="btn" href="#/updates">Open Updates</a>
          ) : null}
          <Button onClick={data.refresh}>Retry</Button>
        </div>
      )}
      {!data.loading && data.error === null && items.length === 0 ? (
        <EmptyState title={emptyTitle(view.kind, filtered)}>{emptyMeaning(view.kind, filtered)}</EmptyState>
      ) : null}
      {items.length === 0 ? null : (
        <ul className="rs-list" aria-label={TAB_LABELS[view.kind]}>
          {items.map((item) => (
            <ResultRow
              key={`${item.repo}#${item.pr_number}`}
              item={item}
              kind={view.kind}
              onRepo={(repo) => setFilters({ repo })}
            />
          ))}
        </ul>
      )}
      {data.hasMore ? (
        <div className="rs-more" ref={sentinel}>
          <Button onClick={data.loadMore} disabled={data.loadingMore}>
            {data.loadingMore ? "Loading…" : "Show more"}
          </Button>
        </div>
      ) : null}
      {data.first === null ? null : (
        <p className="sbx-muted rs-stamp">Updated {rel(data.first.generated_at)}. Refreshes every minute.</p>
      )}
    </div>
  );
}
