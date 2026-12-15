import type { SandboxTask } from "../../../shared/dto/sandbox";
import { Chip, EmptyState } from "../../components";
import { ExternalLink, IssueLink, PrLink, repoUrl } from "./TaskLinkChips";
import { isLive, liveTimeText, waitReason } from "./task-live";
import { policyOf, taskSource } from "./task-filters";
import { shortModel, STATE_PALETTE } from "./task-view";

const ORDER: Readonly<Record<string, number>> = { running: 0, "waiting-quota": 1, queued: 2 };

/** One card per running, queued or waiting task. The dispatcher's real state shows once, with its reason and time. */
export function LiveWorkTab({ tasks, titles }: { readonly tasks: readonly SandboxTask[]; readonly titles: ReadonlyMap<string, string> }) {
  const live = tasks.filter(isLive).sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9));
  if (live.length === 0) return <EmptyState title="No task is running">Create a task and it appears here while it runs or waits for quota.</EmptyState>;
  return (
    <div className="ov-cards lw-cards">
      {live.map((task) => {
        const reason = waitReason(task);
        const source = taskSource(task);
        const policy = policyOf(task);
        return (
          <article className="ov-task lw-card" key={task.id} data-state={task.state}>
            <header className="lw-head">
              <a className="lw-title" href={`#/sandbox/tasks?task=${encodeURIComponent(task.id)}`}>{titles.get(task.id) ?? task.repo}</a>
              <Chip status={STATE_PALETTE[task.state]}>{task.state}</Chip>
            </header>
            <p className="lw-time">{liveTimeText(task)}</p>
            {reason === null ? null : <p className="lw-reason" role="note">{reason}</p>}
            <p className="lw-meta">
              <ExternalLink url={repoUrl(task.repo)} label={`Open ${task.repo} on GitHub`}>{task.repo}</ExternalLink>
              <IssueLink task={task} />
              <PrLink task={task} />
            </p>
            <p className="lw-meta sbx-muted">
              <span className="mono" title={task.model ?? undefined}>{source ?? shortModel(task.model)}</span>
              <Chip status={policy === "no-train" ? "done" : "skipped"}>{policy === "no-train" ? "no-train" : "may train"}</Chip>
              <span>{task.attempts} {task.attempts === 1 ? "try" : "tries"}</span>
            </p>
          </article>
        );
      })}
    </div>
  );
}
