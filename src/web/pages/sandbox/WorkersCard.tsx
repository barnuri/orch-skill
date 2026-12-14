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
        <span>Max parallel workers (1 to {MAX_WORKERS})</span>
        <input className="sandbox-input" type="number" min={1} max={MAX_WORKERS} value={value} onChange={(event) => setDraft(Number(event.target.value))} />
      </label>
      <Button variant="primary" disabled={draft === null || draft === settings.data.worker_limit || draft < 1 || draft > MAX_WORKERS} onClick={() => { void save(); }}>Save</Button>
      <p className="sbx-muted">Split above {settings.data.threshold_tokens} estimated tokens, at most {settings.data.max_subtasks} subtasks, {settings.data.token_budget} tokens per split task.</p>
    </SetupCard>
  );
}
