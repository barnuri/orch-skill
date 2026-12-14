import { Button, Chip } from "../../components";
import { SetupCard } from "./SetupCard";
import { useLlmHub } from "./use-llm-hub";

const STATE_LABEL = { forward_down: "Forward down", cluster_down: "Cluster down", ui_disabled: "UI disabled" } as const;

/** Link to the llm-hub UI of the sandbox cluster, with a real reachability check and the model count from its API. */
export function LlmHubCard() {
  const { enabled, local, remoteUrl, hub, url, loading, refetch } = useLlmHub();
  if (!enabled) return null;
  const ready = hub?.state === "ready";
  const aside = (
    <>
      {hub === null ? null : <Chip status={ready ? "done" : "waiting"}>{ready ? "Reachable" : STATE_LABEL[hub.state as keyof typeof STATE_LABEL]}</Chip>}
      <Button disabled={loading} onClick={refetch}>{loading ? "Checking…" : "Re-check"}</Button>
    </>
  );
  return (
    <SetupCard title="Sandbox LLM Hub" hint="Models, usage, requests and settings of the hub inside the sandbox cluster. Read-only, reached through a loopback port-forward." aside={aside}>
      {hub === null ? (
        <p className="sbx-muted">{loading ? "Checking the hub…" : "The orch server could not run the check."}</p>
      ) : ready ? (
        <>
          <p className="sbx-line"><span className="sbx-key">Models</span> <strong>{hub.models === null ? "unknown" : String(hub.models)}</strong> · <code>{hub.url}</code></p>
          {local || remoteUrl !== null ? (
            <p className="sbx-line"><a className="btn" href={local ? hub.url : remoteUrl ?? hub.url} target="_blank" rel="noopener noreferrer">Open the llm-hub UI</a></p>
          ) : (
            <p className="sbx-line sbx-muted">The forward runs on that host's loopback. Open <code>{hub.url}</code> on that host.</p>
          )}
        </>
      ) : (
        <>
          <p className="sbx-line">{hub.message}</p>
          {hub.fix === "" ? null : <p className="sbx-line"><span className="sbx-key">Fix</span> run <code>{hub.fix}</code></p>}
        </>
      )}
      {hub === null || ready ? null : <p className="sbx-line sbx-muted">Checked <code>{url}</code> from the orch server.</p>}
    </SetupCard>
  );
}
