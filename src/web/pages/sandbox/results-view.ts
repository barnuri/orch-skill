import type { ResultItem, ResultKind, SandboxResultsQuery } from "../../../shared/dto/sandbox-results";

export type TestRepoMode = "all" | "only" | "hide";

export interface ResultsFilters {
  readonly repo: string | null;
  readonly source: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly q: string;
  /** Test repos: shown with a badge (`all`), only them, or hidden. */
  readonly test: TestRepoMode;
}

export interface ResultsView {
  readonly kind: ResultKind;
  readonly filters: ResultsFilters;
}

export const EMPTY_RESULT_FILTERS: ResultsFilters = { repo: null, source: null, from: null, to: null, q: "", test: "all" };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const TAB_LABELS: Readonly<Record<ResultKind, string>> = { prs: "Pull requests", commits: "Commits to default branches", closed: "Closed" };
const TAB_PATH: Readonly<Record<ResultKind, string>> = { prs: "", commits: "/commits", closed: "/closed" };

export function hasActiveFilters(filters: ResultsFilters): boolean {
  return filters.repo !== null || filters.source !== null || filters.from !== null || filters.to !== null || filters.q.trim() !== "" || filters.test !== "all";
}

/** `#/sandbox/results[/commits|/closed][?repo=&source=&from=&to=&q=]`. Unknown tabs and malformed dates fall back to the default. */
export function parseResultsHash(hash: string): ResultsView {
  const [path = "", query = ""] = hash.split("?");
  const segment = path.split("/")[3];
  const kind = segment === "commits" ? "commits" : segment === "closed" ? "closed" : "prs";
  const params = new URLSearchParams(query);
  const text = (name: string): string | null => {
    const value = params.get(name);
    return value === null || value === "" ? null : value;
  };
  const day = (name: string): string | null => {
    const value = text(name);
    return value !== null && DAY.test(value) ? value : null;
  };
  return { kind, filters: { repo: text("repo"), source: text("source"), from: day("from"), to: day("to"), q: params.get("q") ?? "", test: testMode(params.get("test")) } };
}

const testMode = (value: string | null): TestRepoMode => (value === "only" || value === "hide" ? value : "all");

export function resultsHash(view: ResultsView): string {
  const params = new URLSearchParams();
  const { filters } = view;
  if (filters.repo !== null) params.set("repo", filters.repo);
  if (filters.source !== null) params.set("source", filters.source);
  if (filters.from !== null) params.set("from", filters.from);
  if (filters.to !== null) params.set("to", filters.to);
  if (filters.q.trim() !== "") params.set("q", filters.q.trim());
  if (filters.test !== "all") params.set("test", filters.test);
  const query = params.toString();
  return `#/sandbox/results${TAB_PATH[view.kind]}${query === "" ? "" : `?${query}`}`;
}

/** The request for one page of one tab. */
export function resultsQuery(view: ResultsView, cursor: number): SandboxResultsQuery {
  const { filters } = view;
  return {
    kind: view.kind,
    ...(filters.repo === null ? {} : { repo: filters.repo }),
    ...(filters.source === null ? {} : { source: filters.source }),
    ...(filters.from === null ? {} : { from: filters.from }),
    ...(filters.to === null ? {} : { to: filters.to }),
    ...(filters.q.trim() === "" ? {} : { q: filters.q.trim() }),
    ...(filters.test === "all" ? {} : { test_repo: filters.test }),
    ...(cursor === 0 ? {} : { cursor }),
  };
}

export function emptyTitle(kind: ResultKind, filtered: boolean): string {
  if (filtered) return "Nothing matches these filters";
  return kind === "prs" ? "No open pull request" : kind === "commits" ? "Nothing merged yet" : "No closed pull request";
}

export function emptyMeaning(kind: ResultKind, filtered: boolean): string {
  if (filtered) return "Clear a filter to see more. The tab counts already follow the filters.";
  if (kind === "prs") return "The sandbox has no pull request that is still open. A new one appears here when a task finishes.";
  if (kind === "commits") return "No pull request that the sandbox opened has been merged yet. The sandbox never pushes to a default branch itself. It merges only where you allowed auto-merge.";
  return "No pull request of the sandbox was closed without a merge.";
}

export function sizeLabel(item: Pick<ResultItem, "size">): string {
  if (item.size === null) return "size unknown";
  return `+${item.size.additions} −${item.size.deletions} · ${item.size.files} ${item.size.files === 1 ? "file" : "files"}`;
}

export type CiBadge = { readonly label: string; readonly tone: "done" | "error" | "running" | "skipped" };

/** CI state of a PR. `tests unverified` when neither GitHub checks nor the worker report a result. */
export function ciBadge(item: Pick<ResultItem, "ci" | "tests_passed">): CiBadge {
  if (item.ci === "passing") return { label: "CI passing", tone: "done" };
  if (item.ci === "failing") return { label: "CI failing", tone: "error" };
  if (item.ci === "pending") return { label: "CI running", tone: "running" };
  if (item.tests_passed === true) return { label: "worker tests passed", tone: "done" };
  if (item.tests_passed === false) return { label: "worker tests failed", tone: "error" };
  return { label: "tests unverified", tone: "skipped" };
}

/** Where the task or chat that made the PR lives in the dashboard. */
export function originHref(item: Pick<ResultItem, "origin">): string {
  const { origin } = item;
  return origin.kind === "chat" && origin.chat_id !== null
    ? `#/sandbox/chat?chat=${encodeURIComponent(origin.chat_id)}`
    : `#/sandbox/tasks?task=${encodeURIComponent(origin.task_id)}`;
}

export function originLabel(item: Pick<ResultItem, "origin">): string {
  const { origin } = item;
  return origin.kind === "chat" && origin.chat_id !== null ? `chat ${origin.chat_id.slice(0, 8)}` : `task ${origin.task_id.slice(0, 8)}`;
}

/** Hash of the filtered Tasks or Results view that each Overview stat opens. */
export const STAT_LINKS = {
  running: "#/sandbox/tasks?state=running",
  queued: "#/sandbox/tasks?state=queued",
  waiting: "#/sandbox/tasks?state=waiting-quota",
  failed: "#/sandbox/tasks?state=failed",
  needs: "#/sandbox/tasks/needs",
} as const;

export function weekStartDay(now: Date): string {
  const start = new Date(now);
  start.setDate(start.getDate() - 6);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
}
