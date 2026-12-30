import { isClosedTaskState, sandboxTaskState, TASK_STATES, type SandboxTask, type SandboxTaskState } from "../../../shared/dto/sandbox";

export const TASK_TABS = ["tasks", "live", "needs"] as const;
export type TaskTab = (typeof TASK_TABS)[number];
export { TASK_STATES };
export const FILTER_STORAGE_KEY = "orch.sandbox.tasks.filters";

export type Yes = "yes" | "no";
export interface TaskFilters {
  readonly state: SandboxTaskState | "closed" | null;
  readonly pr: Yes | null;
  readonly issue: Yes | null;
  readonly kind: "parent" | "child" | null;
  readonly dismissed: Yes | null;
  readonly test: Yes | null;
  readonly repo: string | null;
  readonly source: string | null;
  readonly policy: "no-train" | "may-train" | null;
  readonly q: string;
}
export const EMPTY_FILTERS: TaskFilters = { state: null, pr: null, issue: null, kind: null, dismissed: null, test: null, repo: null, source: null, policy: null, q: "" };

/** Ids of split parents and of their subtasks. */
export interface TaskLinks { readonly parents: ReadonlySet<string>; readonly children: ReadonlySet<string> }
export const NO_LINKS: TaskLinks = { parents: new Set(), children: new Set() };

/** `key:gemini:1` becomes `gemini`: the source the dispatcher last selected, else the model id. */
export function taskSource(task: SandboxTask): string | null {
  const selected = task.sources?.findLast((step) => step.kind === "selected" && typeof step.source === "string");
  if (selected?.source) return selected.source.replace(/^key:/, "").replace(/:\d+$/, "");
  return task.model ?? null;
}

/** `may-train` and unknown both count as may-train (D26: unknown = may-train). */
export const policyOf = (task: SandboxTask): "no-train" | "may-train" => (task.policy === "no-train" ? "no-train" : "may-train");
export const hasIssue = (task: SandboxTask): boolean => task.issue !== null && task.issue !== undefined && String(task.issue) !== "";
export const isDismissed = (task: SandboxTask): boolean => sandboxTaskState(task) === "dismissed";
export const isClosed = (task: SandboxTask): boolean => isClosedTaskState(sandboxTaskState(task));
export const isTestRepo = (task: SandboxTask): boolean => (task.isTest ?? task.test_repo) === true;
export const hasPr = (task: SandboxTask): boolean => typeof task.pr_url === "string" && task.pr_url !== "";

export type Dim = "state" | "pr" | "issue" | "kind" | "dismissed" | "test";

/** One filter chip. `dim` is the single filter dimension it controls. */
export interface FilterChip { readonly id: string; readonly label: string; readonly dim: Dim; readonly value: string | null }
export const FILTER_CHIPS: readonly FilterChip[] = [
  { id: "all", label: "All", dim: "state", value: null },
  { id: "running", label: "Running", dim: "state", value: "running" },
  { id: "queued", label: "Queued", dim: "state", value: "queued" },
  { id: "waiting-quota", label: "Waiting quota", dim: "state", value: "waiting-quota" },
  { id: "failed", label: "Failed", dim: "state", value: "failed" },
  { id: "done", label: "Done", dim: "state", value: "done" },
  { id: "closed", label: "Closed", dim: "state", value: "closed" },
  { id: "has-pr", label: "Has PR", dim: "pr", value: "yes" },
  { id: "no-pr", label: "No PR", dim: "pr", value: "no" },
  { id: "has-issue", label: "Has issue", dim: "issue", value: "yes" },
  { id: "no-issue", label: "Chat-created", dim: "issue", value: "no" },
  { id: "dismissed", label: "Dismissed", dim: "dismissed", value: "yes" },
  { id: "test-repo", label: "Test repos", dim: "test", value: "yes" },
  { id: "parents", label: "Parent tasks", dim: "kind", value: "parent" },
  { id: "children", label: "Children", dim: "kind", value: "child" },
];

/** Whether a task passes the filters. `skip` leaves one dimension out, for the live chip counts. */
export function matches(task: SandboxTask, filters: TaskFilters, links: TaskLinks, skip: Dim | null = null): boolean {
  if (skip !== "state" && filters.state !== null) {
    if (filters.state === "closed" ? !isClosed(task) : sandboxTaskState(task) !== filters.state) { return false; }
  }
  if (skip !== "pr" && filters.pr !== null && hasPr(task) !== (filters.pr === "yes")) return false;
  if (skip !== "issue" && filters.issue !== null && hasIssue(task) !== (filters.issue === "yes")) return false;
  if (skip !== "kind" && filters.kind !== null && !(filters.kind === "parent" ? links.parents : links.children).has(task.id)) return false;
  if (skip !== "dismissed" && filters.dismissed !== null && isDismissed(task) !== (filters.dismissed === "yes")) return false;
  if (skip !== "test" && filters.test !== null && isTestRepo(task) !== (filters.test === "yes")) return false;
  if (filters.repo !== null && task.repo !== filters.repo) return false;
  if (filters.source !== null && taskSource(task) !== filters.source) return false;
  if (filters.policy !== null && policyOf(task) !== filters.policy) return false;
  const needle = filters.q.trim().toLowerCase();
  if (needle === "") return true;
  return [task.repo, task.id, hasIssue(task) ? `#${String(task.issue)}` : "", task.reason ?? "", taskSource(task) ?? "", task.model ?? ""].some((part) => part.toLowerCase().includes(needle));
}

export function applyFilters(tasks: readonly SandboxTask[], filters: TaskFilters, links: TaskLinks): SandboxTask[] {
  return tasks.filter((task) => matches(task, filters, links));
}

/** Live count of a chip: the tasks that pass every other filter plus this chip. */
export function chipCount(tasks: readonly SandboxTask[], filters: TaskFilters, links: TaskLinks, chip: FilterChip): number {
  const own = withChip(filters, chip);
  return tasks.filter((task) => matches(task, own, links)).length;
}

export function withChip(filters: TaskFilters, chip: FilterChip): TaskFilters {
  return { ...filters, [chip.dim]: chip.value } as TaskFilters;
}

export function chipActive(filters: TaskFilters, chip: FilterChip): boolean {
  return filters[chip.dim] === chip.value;
}

/** Filters with a chip toggled: a second click on the active chip clears its dimension. */
export function toggleChip(filters: TaskFilters, chip: FilterChip): TaskFilters {
  return chipActive(filters, chip) ? withChip(filters, { ...chip, value: null }) : withChip(filters, chip);
}

export function hasActiveFilters(filters: TaskFilters): boolean {
  return (Object.keys(EMPTY_FILTERS) as (keyof TaskFilters)[]).some((key) => filters[key] !== EMPTY_FILTERS[key]);
}

const oneOf = <T extends string>(value: string | null, allowed: readonly T[]): T | null => (value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null);

export function parseFilters(query: string | URLSearchParams): TaskFilters {
  const params = typeof query === "string" ? new URLSearchParams(query.replace(/^\?/, "")) : query;
  const text = (name: string): string | null => { const value = params.get(name); return value === null || value === "" ? null : value; };
  return {
    state: oneOf(text("state"), [...TASK_STATES, "closed"] as const),
    pr: oneOf(text("pr"), ["yes", "no"] as const),
    issue: oneOf(text("issue"), ["yes", "no"] as const),
    kind: oneOf(text("kind"), ["parent", "child"] as const),
    dismissed: oneOf(text("dismissed"), ["yes", "no"] as const),
    test: oneOf(text("test"), ["yes", "no"] as const),
    repo: text("repo"),
    source: text("source"),
    policy: oneOf(text("policy"), ["no-train", "may-train"] as const),
    q: params.get("q") ?? "",
  };
}

export function filtersToParams(filters: TaskFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of Object.keys(EMPTY_FILTERS) as (keyof TaskFilters)[]) {
    const value = filters[key];
    if (value !== null && value !== "") params.set(key, value);
  }
  return params;
}

export interface TasksHash { readonly tab: TaskTab; readonly filters: TaskFilters; readonly task: string | null; readonly hasFilterParams: boolean }

/** `#/sandbox/tasks[/<tab>][?filters&task=<id>]`. */
export function parseTasksHash(hash: string): TasksHash {
  const [path = "", query = ""] = hash.split("?");
  const tab = oneOf(path.split("/")[3] ?? null, TASK_TABS) ?? "tasks";
  const params = new URLSearchParams(query);
  const task = params.get("task");
  const filters = parseFilters(params);
  return { tab, filters, task: task === "" ? null : task, hasFilterParams: hasActiveFilters(filters) };
}

export function tasksHash(tab: TaskTab, filters: TaskFilters, task: string | null = null): string {
  const params = tab === "tasks" ? filtersToParams(filters) : new URLSearchParams();
  if (task !== null) params.set("task", task);
  const query = params.toString();
  return `#/sandbox/tasks${tab === "tasks" ? "" : `/${tab}`}${query === "" ? "" : `?${query}`}`;
}

/** Filters to open when the URL carries none: the last set saved in localStorage. */
export function loadSavedFilters(storage: Pick<Storage, "getItem"> | undefined): TaskFilters {
  try {
    const raw = storage?.getItem(FILTER_STORAGE_KEY);
    return raw === null || raw === undefined ? EMPTY_FILTERS : parseFilters(raw);
  } catch {
    return EMPTY_FILTERS;
  }
}

export function saveFilters(storage: Pick<Storage, "setItem"> | undefined, filters: TaskFilters): void {
  try { storage?.setItem(FILTER_STORAGE_KEY, filtersToParams(filters).toString()); } catch { /* storage full or blocked: the URL still carries the filters */ }
}

export function distinct(tasks: readonly SandboxTask[], pick: (task: SandboxTask) => string | null): string[] {
  return [...new Set(tasks.map(pick).filter((value): value is string => value !== null))].sort();
}
