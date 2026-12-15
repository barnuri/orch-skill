import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { queryClient, useSandboxVisible } from "../../api/queries";
import { describeFailure } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button } from "../../components";
import { useToast } from "../../components/Toast";
import { SetupCard } from "./SetupCard";

const MAX_WORKERS = 12;

/** Setup > Models: how many workers run at once. Split tasks use the extra workers. */
export function WorkersCard() {
  const push = useToast();
  const { visible } = useSandboxVisible();
  const key = `${hostQueryKey()}:sandbox-split-settings`;
  const settings = useQuery({
    queryKey: [key],
    enabled: visible,
    retry: false,
    queryFn: async () => {
      const result = await sandboxApi.splitSettings();
      return result.kind === "ok" ? result.body : null;
    },
  });
  const [draft, setDraft] = useState<number | null>(null);
  if (settings.data === null || settings.data === undefined) return null;
  const value = draft ?? settings.data.worker_limit;
  const mode = settings.data.worker_limit_mode ?? "manual";
  const capacity = settings.data.capacity;
  const setMode = async (next: "auto" | "manual"): Promise<void> => {
    const result = await sandboxApi.saveSplitSettings({ worker_limit_mode: next });
    if (result.kind !== "ok") {
      push("error", describeFailure(result, "Saving the worker limit mode failed"));
      return;
    }
    await queryClient.invalidateQueries({ queryKey: [key] });
  };
  const save = async (): Promise<void> => {
    const result = await sandboxApi.saveSplitSettings({ worker_limit: value });
    if (result.kind !== "ok") {
      push("error", describeFailure(result, "Saving the worker limit failed"));
      return;
    }
    setDraft(null);
    push("ok", `Max parallel workers: ${result.body.worker_limit}`);
    await queryClient.invalidateQueries({ queryKey: [key] });
  };
  return (
    <SetupCard title="Parallel workers" hint="A big task is split into subtasks that run on different free sources at the same time. Each worker uses CPU and memory of the cluster.">
      <label className="sandbox-field">
        <span>Worker limit</span>
        <select className="sandbox-input" value={mode} onChange={(event) => { void setMode(event.target.value === "auto" ? "auto" : "manual"); }}>
          <option value="auto">Auto (from the node size)</option>
          <option value="manual">Manual</option>
        </select>
      </label>
      <p className="sbx-line" data-testid="effective-limit">
        <span className="sbx-key">Effective limit</span> <strong>{settings.data.effective_limit ?? settings.data.worker_limit}</strong>
        {capacity ? <> · <span className="sbx-key">In use</span> {capacity.running} workers, up to {capacity.used.cpu_cores} CPU and {capacity.used.memory_gib} GiB{capacity.node ? <> of {capacity.node.cpu_cores} CPU and {capacity.node.memory_gib} GiB</> : null}</> : null}
      </p>
      {capacity ? <p className="sbx-muted">{capacity.reason}</p> : null}
      <label className="sandbox-field">
        <span>Manual override (1 to {MAX_WORKERS})</span>
        <input className="sandbox-input" type="number" min={1} max={MAX_WORKERS} value={value} onChange={(event) => setDraft(Number(event.target.value))} />
      </label>
      <Button variant="primary" disabled={draft === null || draft === settings.data.worker_limit || draft < 1 || draft > MAX_WORKERS} onClick={() => { void save(); }}>Save</Button>
      <p className="sbx-muted">Split above {settings.data.threshold_tokens} estimated tokens, at most {settings.data.max_subtasks} subtasks, {settings.data.token_budget} tokens per split task.</p>
    </SetupCard>
  );
}
