import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { queryClient } from "../../api/queries";
import { describeFailure } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button, Chip } from "../../components";
import { useToast } from "../../components/Toast";
import { POLL_MS } from "../../lib/constants";
import { CHILD_PALETTE, durationText, PARENT_PALETTE, planLayers, splitTimings } from "./split-view";

/** Plan, subtasks and the Split action of one task. A task that is not split shows Split while it is queued. */
export function SplitPanel({ taskId, queued }: { readonly taskId: string; readonly queued: boolean }) {
  const push = useToast();
  const [busy, setBusy] = useState(false);
  const key = `${hostQueryKey()}:sandbox-split:${taskId}`;
  const split = useQuery({
    queryKey: [key],
    refetchInterval: POLL_MS,
    retry: false,
    queryFn: async () => {
      const result = await sandboxApi.split(taskId);
      return result.kind === "ok" ? result.body : null;
    },
  });
  const act = async (label: string, run: () => ReturnType<typeof sandboxApi.startSplit>): Promise<void> => {
    setBusy(true);
    const result = await run();
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", describeFailure(result, `${label} failed`));
      return;
    }
    push("ok", `${label} accepted`);
    await queryClient.invalidateQueries({ queryKey: [key] });
  };
  const view = split.data;
  if (view === null || view === undefined) {
    if (!queued) return null;
    return (
      <p className="sandbox-hint">
        <Button disabled={busy} onClick={() => { void act("Split", () => sandboxApi.startSplit(taskId)); }}>Split</Button>{" "}
        Plan the task into subtasks that run in parallel on different free sources.
      </p>
    );
  }
  const timings = splitTimings(view.children);
  return (
    <section className="split-panel" aria-label="Split task">
      <h3>
        Split task <Chip status={PARENT_PALETTE[view.state]}>{view.state}</Chip>{" "}
        <span className="sbx-muted">{view.tokens_used} of {view.token_budget} tokens</span>
      </h3>
      {view.note === null ? null : <p className="sandbox-hint">{view.note}</p>}
      {view.plan === null ? null : (
        <>
          <p className="sandbox-hint">{view.plan.summary}</p>
          <div className="split-graph" role="img" aria-label="Plan graph: subtasks in columns, each after its dependencies">
            {planLayers(view.plan.subtasks, view.added_dependencies).map((layer, index) => (
              <ol key={index} className="split-col">
                {layer.map((task) => {
                  const child = view.children.find((item) => item.subtask === task.id);
                  return (
                    <li key={task.id} className="split-node" data-state={child?.state ?? "pending"}>
                      <strong>{task.id}</strong> <Chip status={CHILD_PALETTE[child?.state ?? "pending"]}>{child?.state ?? "pending"}</Chip>
                      <span className="sbx-muted">{task.goal}</span>
                      <span className="sbx-muted">{task.files.join(", ") || "files: any"}{task.dependsOn.length > 0 ? ` · after ${task.dependsOn.join(", ")}` : ""}</span>
                    </li>
                  );
                })}
              </ol>
            ))}
          </div>
        </>
      )}
      {view.state === "awaiting-approval" ? (
        <p>
          <Button variant="primary" disabled={busy} onClick={() => { void act("Approve plan", () => sandboxApi.approveSplit(taskId)); }}>Approve plan</Button>{" "}
          <span className="sbx-muted">The subtasks start after you approve.</span>
        </p>
      ) : null}
      {view.children.length === 0 ? null : (
        <table className="split-children" aria-label="Subtasks">
          <thead><tr><th>Subtask</th><th>State</th><th>Source</th><th>Tokens</th><th>Time</th></tr></thead>
          <tbody>
            {view.children.map((child) => (
              <tr key={child.subtask}>
                <td>{child.subtask}{child.attempts > 1 ? ` (attempt ${child.attempts})` : ""}</td>
                <td><Chip status={CHILD_PALETTE[child.state]}>{child.state}</Chip></td>
                <td>{child.source === null ? "-" : child.model === null ? child.source : `${child.source} · ${child.model}`}</td>
                <td>{child.tokens}</td>
                <td>{durationText(child.duration_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="sbx-muted">
        {view.sources.length} source{view.sources.length === 1 ? "" : "s"} in parallel
        {timings.wallMs === null ? "" : ` · wall ${durationText(timings.wallMs)} against ${durationText(timings.sequentialMs)} one after another`}
        {view.pull_request === null ? "" : ` · PR #${view.pull_request}`}
      </p>
    </section>
  );
}
