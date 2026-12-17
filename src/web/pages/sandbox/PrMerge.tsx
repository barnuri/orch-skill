import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import { describeFailure, type NonOk } from "../../api/result";
import { Button, Chip } from "../../components";
import { RefLink } from "../../components/RefLink";
import { Toggle } from "../../components/Toggle";
import { useToast } from "../../components/Toast";
import type { SandboxMergePreview } from "../../../shared/dto/sandbox";
import { WAITING_QUERY_PREFIX } from "./use-waiting";
import "./pr-merge.css";

const CHECK_ICON = { green: "✓", pending: "…", red: "✕" } as const;
const CHECK_STATUS = { green: "done", pending: "waiting", red: "error" } as const;

/** Why Confirm stays disabled, or null when the PR can merge. */
export function mergeBlock(preview: SandboxMergePreview): string | null {
  if (preview.can_merge && preview.checks.state === "green" && preview.mergeable && preview.pr.open) return null;
  if (preview.blocked_reason !== null && preview.blocked_reason !== "") return preview.blocked_reason;
  if (!preview.pr.open) return "The pull request is not open.";
  if (preview.checks.state !== "green") return `Checks are ${preview.checks.state === "none" ? "missing" : preview.checks.state}.`;
  if (!preview.mergeable) return `Not mergeable (${preview.mergeable_state}).`;
  return "Merge is not allowed.";
}

/** The reason of a failed call: the 409 message when the server sent one. */
export function failureText(result: NonOk, fallback: string): string {
  if (result.kind === "error" && result.body !== null) {
    const err = result.body.error as unknown;
    if (typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string") return (err as { message: string }).message;
  }
  return describeFailure(result, fallback);
}

export function MergeButton({ taskId, onMerged }: { readonly taskId: string; readonly onMerged?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>Merge</Button>
      {open ? <MergeDialog taskId={taskId} onClose={() => setOpen(false)} onMerged={onMerged} /> : null}
    </>
  );
}

function MergeDialog({ taskId, onClose, onMerged }: { readonly taskId: string; readonly onClose: () => void; readonly onMerged: (() => void) | undefined }) {
  const ref = useRef<HTMLDialogElement>(null);
  const push = useToast();
  const client = useQueryClient();
  const [preview, setPreview] = useState<SandboxMergePreview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  useEffect(() => { const node = ref.current; if (node !== null && !node.open) node.showModal(); }, []);
  useEffect(() => {
    let live = true;
    void sandboxApi.mergePreview(taskId).then((result) => {
      if (!live) return;
      if (result.kind === "ok") setPreview(result.body); else setLoadError(failureText(result as NonOk, "Could not load the merge preview"));
    });
    return () => { live = false; };
  }, [taskId]);
  const block = preview === null ? null : mergeBlock(preview);
  const confirm = async (): Promise<void> => {
    if (preview === null || block !== null) return;
    setBusy(true);
    const result = await sandboxApi.mergePr(taskId);
    setBusy(false);
    if (result.kind === "ok") {
      push("ok", "Merged", { href: preview.pr.url, label: `#${preview.pr.number} ${preview.pr.title}` });
      onMerged?.();
      await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:${WAITING_QUERY_PREFIX}`) });
      ref.current?.close();
      return;
    }
    setRefusal(failureText(result as NonOk, "Merge failed"));
    if (result.kind === "error" && result.status === 409) push("error", failureText(result as NonOk, "Merge refused"));
  };
  const shown = loadError !== "" ? loadError : refusal !== "" ? refusal : block;
  return (
    <dialog ref={ref} className="confirm pm-dialog" aria-labelledby="pm-title" onClose={onClose}>
      <h2 id="pm-title">Merge pull request</h2>
      {preview === null ? <p className="sbx-muted" role="status">{loadError === "" ? "Loading the pull request…" : ""}</p> : (
        <div className="pm-body">
          <p><RefLink kind="pr" href={preview.pr.url}>{`#${preview.pr.number} ${preview.pr.title}`}</RefLink></p>
          <p className="sbx-muted">{preview.repo} · {preview.method} · {preview.changed_lines} changed lines in {preview.files} {preview.files === 1 ? "file" : "files"}</p>
          <ul className="pm-checks" aria-label="Checks">
            {preview.checks.items.length === 0 ? <li className="sbx-muted">No checks reported.</li> : preview.checks.items.map((item) => (
              <li key={item.name} data-state={item.state}><Chip status={CHECK_STATUS[item.state]}><span aria-hidden="true">{CHECK_ICON[item.state]} </span>{item.state}</Chip> {item.name}</li>
            ))}
          </ul>
        </div>
      )}
      {shown === null || shown === "" ? null : <p className="pm-reason" role="alert" data-testid="merge-reason">{shown}</p>}
      <div className="actions">
        <Button autoFocus onClick={() => ref.current?.close()}>Cancel</Button>
        <Button variant="primary" disabled={preview === null || block !== null || busy} onClick={() => void confirm()}>{busy ? "Merging…" : "Confirm merge"}</Button>
      </div>
    </dialog>
  );
}

/** Per-row auto-merge switch: flips at once, rolls back when the PUT fails. */
export function AutoMergeToggle({ taskId, initial }: { readonly taskId: string; readonly initial: boolean }) {
  const push = useToast();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setOn(initial); }, [initial]);
  const change = async (next: boolean): Promise<void> => {
    const before = on;
    setOn(next);
    setBusy(true);
    const result = await sandboxApi.setPrAutoMerge(taskId, next);
    setBusy(false);
    if (result.kind === "ok") { setOn(result.body.auto_merge_pr); return; }
    setOn(before);
    push("error", failureText(result as NonOk, "Could not change auto-merge"));
  };
  return (
    <span className="pm-auto">
      <Toggle label="Auto-merge" on={on} disabled={busy} variant="switch" onChange={(next) => void change(next)} />
      <span className="sbx-muted">Auto-merge</span>
      {on ? <Chip status="done">Auto-merge on</Chip> : null}
    </span>
  );
}
