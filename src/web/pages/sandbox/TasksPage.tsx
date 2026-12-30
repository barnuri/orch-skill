import { foldAttempts } from "../../../shared/board/sandbox-cards";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { sandboxErrorText } from "./sandbox-error";
import { Button, EmptyState, PageHead } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { LiveWorkTab } from "./LiveWorkTab";
import { NeedsYouTab, needsTotal } from "./NeedsYouTab";
import { SandboxInstalledGate } from "./sandbox-installed";
import { TaskDetail } from "./TaskDetail";
import { TaskFilterBar } from "./TaskFilterBar";
import { TaskForm } from "./TaskForm";
import { TaskGroupRow } from "./TaskGroupRow";
import { TaskTable } from "./TaskTable";
import { TaskTabs } from "./TaskTabs";
import { applyFilters, EMPTY_FILTERS, hasActiveFilters, isClosed, isDismissed, loadSavedFilters, parseTasksHash, saveFilters, tasksHash, type TaskFilters, type TaskTab } from "./task-filters";
import { isLive } from "./task-live";
import { groupChildIds } from "./task-view";
import { useSandboxOverview } from "./use-overview";
import { useSandboxGroups } from "./use-sandbox-groups";
import { ShowTestToggle } from "./ShowTestToggle";
import { isTestItem, useShowTest } from "./show-test-repos";
import { useSandboxTasks } from "./use-sandbox-tasks";
import { useTaskLinks } from "./use-task-links";
import "./sandbox.css";
import "./sandbox-tasks.css";
import "./task-filters.css";

/** One query parameter of the current `#/sandbox/...?x=y` hash, for links from the Overview page. */
export function hashParam(name: string): string | null {
  const query = window.location.hash.split("?")[1];
  const value = query === undefined ? null : new URLSearchParams(query).get(name);
  return value === null || value === "" ? null : value;
}

export function TasksPage() {
  return <SandboxInstalledGate><TasksContent /></SandboxInstalledGate>;
}

const subscribe = (onChange: () => void): (() => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};

/** The tab, filters and open task in the URL hash. Without filters in the URL, the last saved filters apply. */
function useTasksView() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => "");
  const parsed = useMemo(() => parseTasksHash(hash), [hash]);
  const saved = useMemo(() => loadSavedFilters(window.localStorage), [hash]);
  const filters = parsed.hasFilterParams || parsed.tab !== "tasks" ? parsed.filters : saved;
  const go = useCallback((tab: TaskTab, next: TaskFilters, task: string | null): void => {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${tasksHash(tab, next, task)}`);
    window.dispatchEvent(new Event("hashchange"));
  }, []);
  return { tab: parsed.tab, filters: parsed.tab === "tasks" ? filters : saved, task: parsed.task, go };
}

function Failed({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <div className="page-error" role="alert">
      <h2>Tasks failed to load</h2>
      <p className="muted">{sandboxErrorText(message)}</p>
      <Button onClick={onRetry}>Retry</Button>
    </div>
  );
}

function TasksTab({ tasks, filters, selectedId, onSelect, onFilters }: { readonly tasks: readonly SandboxTask[]; readonly filters: TaskFilters; readonly selectedId: string | null; readonly onSelect: (id: string) => void; readonly onFilters: (next: TaskFilters) => void }) {
  const groups = useSandboxGroups();
  const links = useTaskLinks(tasks);
  // Legacy group responses omit the dismissal metadata sent with the task list.
  const dismissed = new Set(tasks.filter(isDismissed).map((task) => task.id));
  const groupList = (groups.data ?? []).map((group) => ({
    ...group,
    children: group.children.map((child) => child.state === "failed" && child.id && dismissed.has(child.id)
      ? { ...child, state: "dismissed" } : child),
  }));
  const inGroup = groupChildIds(groupList);
  const loose = tasks.filter((task) => !inGroup.has(task.id));
  if (loose.length === 0 && groupList.length === 0) return <EmptyState title="No tasks yet">Create a task with the form. It appears here as soon as the dispatcher queues it.</EmptyState>;
  const shown = applyFilters(loose, filters, links);
  return (
    <div className="sandbox-queue">
      {groupList.map((group) => <TaskGroupRow key={group.id} group={group} />)}
      <TaskFilterBar tasks={loose} filters={filters} links={links} onChange={onFilters} />
      <p className="sandbox-hint" role="status">{shown.length} of {loose.length} tasks{hasActiveFilters(filters) ? " match the filters" : ""}</p>
      {shown.length === 0 ? <EmptyState title="No task matches">Change the filters or <button type="button" className="tf-link" onClick={() => onFilters(EMPTY_FILTERS)}>clear them</button>.</EmptyState> : <TaskTable tasks={shown} selectedId={selectedId} filters={filters} onSelect={onSelect} onFilter={(patch) => onFilters({ ...filters, ...patch })} />}
    </div>
  );
}

function TasksContent() {
  const view = useTasksView();
  const tasks = useSandboxTasks();
  const overview = useSandboxOverview();
  const [created, setCreated] = useState<string | null>(null);
  const selected = created ?? view.task;
  const { tab, filters, go } = view;

  useEffect(() => { if (tab === "tasks") saveFilters(window.localStorage, filters); }, [tab, filters]);

  const onFilters = (next: TaskFilters): void => { saveFilters(window.localStorage, next); go("tasks", next, view.task); };
  const select = (id: string | null): void => { setCreated(null); go(tab, filters, id); };

  const showTest = useShowTest();
  const all = tasks.data ?? [];
  const list = foldAttempts(showTest ? all : all.filter((task) => !isTestItem(task)));
  const hiddenTest = all.length - (showTest ? all : all.filter((task) => !isTestItem(task))).length;
  const titles = useMemo(() => new Map((overview.data?.running ?? []).map((entry) => [entry.task_id, entry.title])), [overview.data]);
  // The overview and the task list poll independently. Ignore stale attention items.
  const closed = new Set(all.filter(isClosed).map((task) => task.id));
  const needs = overview.data?.needs_you;
  const attention = !needs || !overview.data ? null : {
    ...overview.data,
    needs_you: {
      ...needs,
      failed: needs.failed.filter((item) => !closed.has(item.task_id)),
      pull_requests: needs.pull_requests.filter((item) => !closed.has(item.task_id)),
    },
  };
  const counts = { tasks: list.length, live: list.filter(isLive).length, needs: needsTotal(attention) };

  return (
    <div className="sbx-page sandbox-tasks">
      <PageHead title="Tasks" subtitle="Every task of the sandbox, what runs now and what needs you." />
      <ShowTestToggle hidden={hiddenTest} />
      <div className="sandbox-tasks-grid">
        <TaskForm onCreated={(id) => select(id)} />
        <div className="sandbox-tasks-main">
          <TaskTabs active={tab} counts={counts} filters={filters} />
          <div id="tt-panel" role="tabpanel" aria-labelledby={`tt-tab-${tab}`} className="tt-panel">
            {tasks.isPending ? <PageLoader label="Loading tasks…" onRetry={() => { void tasks.refetch(); }} /> : null}
            {tasks.isError ? <Failed message={tasks.error.message} onRetry={() => { void tasks.refetch(); }} /> : null}
            {tasks.data === undefined ? null : tab === "tasks" ? <TasksTab tasks={list} filters={filters} selectedId={selected} onSelect={select} onFilters={onFilters} /> : null}
            {tasks.data === undefined || tab !== "live" ? null : <LiveWorkTab tasks={list} titles={titles} />}
            {tab !== "needs" ? null : attention !== null ? <NeedsYouTab data={attention} /> : overview.state === "error" ? <Failed message={overview.message} onRetry={overview.refetch} /> : <PageLoader label="Loading…" onRetry={overview.refetch} />}
          </div>
        </div>
      </div>
      {selected === null ? null : <TaskDetail key={selected} taskId={selected} onClose={() => select(null)} />}
    </div>
  );
}
