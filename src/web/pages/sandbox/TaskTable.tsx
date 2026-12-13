import type { SandboxTask } from "../../../shared/dto/sandbox";
import { Chip } from "../../components";
import { issueLabel, safeLink, shortModel, STATE_PALETTE } from "./task-view";
import { TaskRowActions } from "./TaskRowActions";

function Link({ url, label }: { readonly url: string | null | undefined; readonly label: string }) {
  const href = safeLink(url);
  return href === null ? <span className="muted">{label === "" ? "none" : label}</span> : <a href={href} target="_blank" rel="noopener noreferrer">{label === "" ? "open" : label}</a>;
}

/** The live queue. Each row is a button that opens the row detail. */
export function TaskTable({ tasks, selectedId, onSelect }: { readonly tasks: readonly SandboxTask[]; readonly selectedId: string | null; readonly onSelect: (id: string) => void }) {
  return (
    <div className="sandbox-task-table" role="table" aria-label="Task queue">
      <div className="sandbox-task-head" role="row">
        {["State", "Repo", "Issue", "PR", "Tries", "Model", "Policy", ""].map((label) => <span role="columnheader" key={label || "actions"} aria-label={label === "" ? "Actions" : undefined}>{label}</span>)}
      </div>
      {tasks.map((task) => (
        <div className="sandbox-task-row" role="row" key={task.id} data-selected={task.id === selectedId}>
          <span role="cell"><button type="button" className="sandbox-task-open" aria-label={`Open task ${task.id}`} onClick={() => onSelect(task.id)}><Chip status={STATE_PALETTE[task.state]}>{task.state}</Chip></button></span>
          <strong role="cell" data-label="Repo">{task.repo}</strong>
          <span role="cell" data-label="Issue"><Link url={task.issue_url} label={issueLabel(task)} /></span>
          <span role="cell" data-label="PR"><Link url={task.pr_url} label={task.pr_url ? "PR" : ""} /></span>
          <span role="cell" data-label="Tries" className="mono">{task.attempts}</span>
          <span role="cell" data-label="Model" className="mono sandbox-model" title={task.model ?? undefined}>{shortModel(task.model)}</span>
          <span role="cell" data-label="Policy"><Chip status={task.policy === "no-train" ? "done" : "waiting"}>{task.policy ?? "unknown"}</Chip></span>
          <span role="cell" className="sandbox-task-actions"><TaskRowActions task={task} /></span>
          {task.state === "failed" && task.reason ? <p className="sandbox-task-reason" role="note"><strong>Failed:</strong> {task.reason}</p> : null}
        </div>
      ))}
    </div>
  );
}
