import type { ResultItem, ResultKind } from "../../../shared/dto/sandbox-results";
import { Chip } from "../../components";
import { fmtTime, rel } from "../../lib/format";
import { safeLink, shortModel } from "./task-view";
import { ciBadge, originHref, originLabel, sizeLabel } from "./results-view";

interface Props {
  readonly item: ResultItem;
  readonly kind: ResultKind;
  readonly onRepo: (repo: string) => void;
}

/** One result: the PR or the commit it produced, who made it and where it stands. */
export function ResultRow({ item, kind, onRepo }: Props) {
  const badge = ciBadge(item);
  const when = kind === "prs" ? item.opened_at : item.closed_at ?? item.opened_at;
  const prLink = safeLink(item.pr_url);
  return (
    <li className="rs-row">
      <div className="rs-main">
        {kind === "commits" && item.commit !== null ? (
          <p className="rs-head">
            <a className="mono rs-sha" href={safeLink(item.commit.url) ?? undefined} target="_blank" rel="noreferrer" title="Open the commit">{item.commit.short}</a>
            <a className="rs-title" href={safeLink(item.commit.url) ?? undefined} target="_blank" rel="noreferrer">{item.commit.message === "" ? item.title : item.commit.message}</a>
          </p>
        ) : (
          <p className="rs-head">
            <a className="rs-title" href={prLink ?? undefined} target="_blank" rel="noreferrer" title="Open the pull request">{item.title}</a>
            {item.state === "closed" ? <Chip status="cancelled">closed, not merged</Chip> : null}
          </p>
        )}
        <p className="rs-line">
          <button type="button" className="rs-repo" onClick={() => onRepo(item.repo)} title={`Show only ${item.repo}`}>{item.repo}</button>
          {item.branch === null ? null : <span className="mono rs-branch" title="Branch">{item.branch}</span>}
          <a href={prLink ?? undefined} target="_blank" rel="noreferrer" title="Open the pull request">PR #{item.pr_number}</a>
          <a href={originHref(item)} title={item.origin.kind === "chat" ? "Open the chat that made it" : "Open the task that made it"}>{originLabel(item)}</a>
        </p>
        <p className="rs-line sbx-muted">
          <span title={item.model ?? undefined}>{item.source === null ? "source unknown" : item.source}{item.model === null ? "" : ` · ${shortModel(item.model)}`}</span>
          <span title={fmtTime(when)}>{kind === "prs" ? "opened" : item.state === "merged" ? "merged" : "closed"} {rel(when)}</span>
          {item.state === "merged" && item.merged_by !== null ? <span>by {item.merged_by}</span> : null}
          {item.state === "merged" && item.base !== null ? <span>into <span className="mono">{item.base}</span></span> : null}
        </p>
      </div>
      <div className="rs-side">
        <span className="rs-size mono" title="Lines added, lines removed, files">{sizeLabel(item)}</span>
        {kind === "prs" ? <Chip status={badge.tone}>{badge.label}</Chip> : null}
        {item.subtasks === null ? null : <Chip status="running" title="The PR text lists the subtasks of a split task">{item.subtasks} subtasks</Chip>}
      </div>
    </li>
  );
}
