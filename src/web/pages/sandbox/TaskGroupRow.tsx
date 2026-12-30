import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { isClosedTaskState, type SandboxGroup, type SandboxGroupChild } from "../../../shared/dto/sandbox";
import { hostQueryKey } from "../../api/hosts";
import { describeFailure } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button, Chip, RefLink } from "../../components";
import { useConfirm } from "../../components/ConfirmDialog";
import { useToast } from "../../components/Toast";
import { ACTIVE_STATES, GROUP_PALETTE, issueLabel, RETRY_STATES, safeLink, shortModel, taskPalette } from "./task-view";
import { DismissButton } from "./TaskRowActions";
import { GROUPS_KEY } from "./use-sandbox-groups";
import { TASKS_KEY } from "./use-sandbox-tasks";

function PrLink({ url }: { readonly url: string | null | undefined }) {
  const href = safeLink(url);
  return href === null ? <RefLink kind="pr">no PR</RefLink> : <RefLink kind="pr" href={href}>PR</RefLink>;
}

function useGroupAction(group: SandboxGroup) {
  const confirm = useConfirm();
  const push = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (kind: "retry" | "cancel", repo?: string): Promise<void> => {
    const scope = repo ?? "every repository";
    const ok = await confirm(kind === "retry"
      ? { title: `Retry ${scope}?`, body: "Failed and cancelled tasks go back to the queue. A repository without a task creates its issue again.", confirmLabel: "Retry", danger: false }
      : { title: `Cancel ${scope}?`, body: "Queued and running workers stop. The tasks can be retried later.", confirmLabel: repo === undefined ? "Cancel group" : "Cancel task", danger: false });
    if (!ok) return;
    setBusy(true);
    const result = await (kind === "retry" ? sandboxApi.retryGroup(group.id, repo) : sandboxApi.cancelGroup(group.id, repo));
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", describeFailure(result, `${kind === "retry" ? "Retry" : "Cancel"} failed`));
      return;
    }
    push("ok", `${kind === "retry" ? "Retry" : "Cancel"} accepted`);
    await client.invalidateQueries({ queryKey: [`${hostQueryKey()}:${GROUPS_KEY}`] });
    await client.invalidateQueries({ queryKey: [`${hostQueryKey()}:${TASKS_KEY}`] });
  };
  return { busy, run };
}

function ChildRow({ group, child, busy, onAction }: { readonly group: SandboxGroup; readonly child: SandboxGroupChild; readonly busy: boolean; readonly onAction: (kind: "retry" | "cancel", repo: string) => void }) {
  const retry = RETRY_STATES.includes(child.state);
  const cancel = ACTIVE_STATES.includes(child.state);
  return (
    <li className="sandbox-group-child" aria-label={`${child.repo} in ${group.title}`}>
      <span data-label="Repo"><RefLink kind="repo" href={`https://github.com/${child.repo}`}>{child.repo}</RefLink></span>
      <span data-label="State"><Chip status={taskPalette(child.state)}>{child.state}</Chip></span>
      <span data-label="PR"><PrLink url={child.pr_url} /></span>
      <span data-label="Model" className="mono sandbox-model" title={child.model ?? undefined}>{shortModel(child.model)}</span>
      <span data-label="Policy"><Chip status={child.policy === "no-train" ? "done" : "waiting"}>{child.policy ?? "unknown"}</Chip></span>
      <span className="sandbox-task-actions">
        {child.state === "dismissed" && child.id !== null ? <DismissButton taskId={child.id} disabled={busy} undo /> : null}
        {retry ? <Button disabled={busy} aria-label={`Retry ${child.repo}`} onClick={() => onAction("retry", child.repo)}>Retry</Button> : null}
        {cancel ? <Button disabled={busy} aria-label={`Cancel ${child.repo}`} onClick={() => onAction("cancel", child.repo)}>Cancel</Button> : null}
      </span>
      {child.reason ? <p className={child.state === "failed" ? "sandbox-task-reason" : "sandbox-hint"} role="note"><strong>{child.state === "failed" ? "Failed:" : "Note:"}</strong> {child.reason}{child.id === null ? "" : ` (${issueLabel(child)})`}</p> : null}
    </li>
  );
}

/** One multi-repo group: title, derived state, one badge per repo; expands to the child rows. */
export function TaskGroupRow({ group }: { readonly group: SandboxGroup }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const { busy, run } = useGroupAction(group);
  const closed = group.children.length > 0 && group.children.every((child) => isClosedTaskState(child.state));
  const retry = group.children.some((child) => RETRY_STATES.includes(child.state));
  const cancel = group.children.some((child) => ACTIVE_STATES.includes(child.state));
  return (
    <section className="sandbox-group" aria-label={`Group ${group.title}`} data-state={group.state}>
      <div className="sandbox-group-head">
        <button type="button" className="sandbox-group-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          <span aria-hidden="true">{open ? "−" : "+"}</span>
          <strong>{group.title}</strong>
        </button>
        <Chip status={closed ? "skipped" : GROUP_PALETTE[group.state]}>{closed ? "closed" : group.state}</Chip>
        <span className="sandbox-task-actions">
          {retry ? <Button disabled={busy} aria-label={`Retry group ${group.title}`} onClick={() => { void run("retry"); }}>Retry all</Button> : null}
          {cancel ? <Button disabled={busy} aria-label={`Cancel group ${group.title}`} onClick={() => { void run("cancel"); }}>Cancel all</Button> : null}
        </span>
      </div>
      <ul className="sandbox-group-badges" aria-label="Repositories">
        {group.children.map((child) => (
          <li key={child.repo}>
            <Chip status={taskPalette(child.state)} title={child.reason ?? undefined}>{child.repo.split("/").at(-1)} · {child.state}</Chip>
            {safeLink(child.pr_url) === null ? null : <RefLink kind="pr" href={safeLink(child.pr_url)} label={`PR of ${child.repo}`}>PR</RefLink>}
          </li>
        ))}
      </ul>
      <ul id={panel} className="sandbox-group-children" hidden={!open} aria-label="Group tasks">
        {group.children.map((child) => <ChildRow key={child.repo} group={group} child={child} busy={busy} onAction={(kind, repo) => { void run(kind, repo); }} />)}
      </ul>
    </section>
  );
}
