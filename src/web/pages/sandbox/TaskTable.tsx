import type { KeyboardEvent, MouseEvent } from "react";
import { isClosedTaskState, isSandboxTaskState, type SandboxTask } from "../../../shared/dto/sandbox";
import { Chip } from "../../components";
import { ExternalLink, IssueLink, PrLink, repoUrl } from "./TaskLinkChips";
import { policyOf, taskSource, type TaskFilters } from "./task-filters";
import { activityLabel, shortModel, taskPalette } from "./task-view";
import { TaskRowActions } from "./TaskRowActions";

type Patch = Partial<TaskFilters>;

function FilterButton({ label, active, onClick, children, title }: { readonly label: string; readonly title?: string | undefined; readonly active: boolean; readonly onClick: () => void; readonly children: React.ReactNode }) {
  return <button type="button" className="tt-filter" aria-pressed={active} aria-label={label} title={title} onClick={onClick}>{children}</button>;
}

/** The task list. The row opens the task. Repo, state, source and policy chips filter the list, and issue and PR open GitHub in a new tab. */
export function TaskTable({ tasks, selectedId, filters, onSelect, onFilter }: {
  readonly tasks: readonly SandboxTask[];
  readonly selectedId: string | null;
  readonly filters: TaskFilters;
  readonly onSelect: (id: string) => void;
  readonly onFilter: (patch: Patch) => void;
}) {
  const open = (event: MouseEvent, id: string): void => {
    if ((event.target as HTMLElement).closest("a, button, select, input")) return;
    onSelect(id);
  };
  const key = (event: KeyboardEvent, id: string): void => {
    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onSelect(id);
    }
  };
  return (
    <div className="sandbox-task-table" role="table" aria-label="Task queue">
      <div className="sandbox-task-head" role="row">
        {["State", "Repo", "Issue", "PR", "Tries", "Source", "Policy", ""].map((label) => <span role="columnheader" key={label || "actions"} aria-label={label === "" ? "Actions" : undefined}>{label}</span>)}
      </div>
      {tasks.map((task) => {
        const state = task.state;
        const badge = <Chip status={taskPalette(state)} title={task.dismissed ? `Dismissed by ${task.dismissed.by}` : undefined}>{state}</Chip>;
        const source = taskSource(task);
        const policy = policyOf(task);
        return (
          <div className="sandbox-task-row" role="row" key={task.id} data-selected={task.id === selectedId} tabIndex={0} onClick={(event) => open(event, task.id)} onKeyDown={(event) => key(event, task.id)}>
            <span role="cell">
              {isSandboxTaskState(state) ? (
                <FilterButton label={`Filter by state ${state}`} active={filters.state === state} onClick={() => onFilter({ state: filters.state === state ? null : state })}>{badge}</FilterButton>
              ) : badge}
              {task.stale && !isClosedTaskState(state) ? <Chip status="blocked-user">Stale</Chip> : null}
              {activityLabel(task) ? <small className="muted sandbox-activity">{activityLabel(task)}</small> : null}
            </span>
            <span role="cell" data-label="Repo" className="tt-repo">
              <FilterButton label={`Filter by repo ${task.repo}`} active={filters.repo === task.repo} onClick={() => onFilter({ repo: filters.repo === task.repo ? null : task.repo })}><strong>{task.repo}</strong></FilterButton>
              <ExternalLink kind="repo" url={repoUrl(task.repo)} label={`Open ${task.repo} on GitHub`}>{""}</ExternalLink>
              {task.test_repo === true ? <Chip status="skipped" title="Matches a test-repo pattern: it never counts toward Needs you">test repo</Chip> : null}
            </span>
            <IssuePrCells task={task} />
            <span role="cell" data-label="Tries" className="mono">{task.attempts}</span>
            <span role="cell" data-label="Source" className="mono sandbox-model" title={task.model ?? undefined}>
              {source === null ? "not set" : <FilterButton label={`Filter by source ${source}`} title={task.model ?? undefined} active={filters.source === source} onClick={() => onFilter({ source: filters.source === source ? null : source })}>{source === task.model ? shortModel(source) : source}</FilterButton>}
            </span>
            <span role="cell" data-label="Policy"><FilterButton label={`Filter by policy ${policy}`} active={filters.policy === policy} onClick={() => onFilter({ policy: filters.policy === policy ? null : policy })}><Chip status={policy === "no-train" ? "done" : "waiting"}>{task.policy ?? "unknown"}</Chip></FilterButton></span>
            <span role="cell" className="sandbox-task-actions">
              <button type="button" className="btn sandbox-task-open" aria-label={`Open task ${task.id}`} onClick={() => onSelect(task.id)}>Open</button>
              <TaskRowActions task={task} />
            </span>
            {task.state === "failed" && task.reason ? <p className="sandbox-task-reason" role="note"><strong>Failed:</strong> {task.reason}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

function IssuePrCells({ task }: { readonly task: SandboxTask }) {
  return (
    <>
      <span role="cell" data-label="Issue"><IssueLink task={task} /></span>
      <span role="cell" data-label="PR"><PrLink task={task} /></span>
    </>
  );
}
