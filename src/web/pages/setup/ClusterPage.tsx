import { Button, Chip, EmptyState, KpiTile, PanelBox } from "../../components";
import { SetupGate } from "./SetupGate";
import { SetupLayout } from "./SetupLayout";
import { CLUSTER_CHECKS, checkState, useControllerStatus } from "./controller-status";

function checkDetail(value: unknown): string {
  return typeof value === "string" ? `controller reports ${value}` : "not reported by the controller";
}

export function ClusterPage() {
  const status = useControllerStatus();
  const metrics = status.metrics;
  const checks = CLUSTER_CHECKS.map((check) => ({ ...check, state: checkState(metrics[check.key]), detail: checkDetail(metrics[check.key]) }));
  const ready = checks.filter((check) => check.state === "done").length;
  const checkedAt = status.checkedAt === null ? "no check yet" : `checked ${new Date(status.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  return (
    <SetupLayout screen="cluster" title="Cluster" subtitle="Verify the Kubernetes boundary and durable storage before enabling tasks." toolbar={<Button disabled={status.state === "loading"} onClick={status.refetch}>{status.state === "loading" ? "Checking…" : "Re-check cluster"}</Button>}>
      {/* "empty" has its own EmptyState below, so the gate passes children through for it. */}
      <SetupGate state={status.state === "empty" ? "ready" : status.state} label="controller status" message={status.message} onRetry={status.refetch}>
        {status.state === "empty" ? (
          <EmptyState title="No controller registered yet">{status.message}</EmptyState>
        ) : (
          <>
            <section className="setup-kpis" aria-label="Cluster summary">
              <KpiTile label="Controller" value={status.health ?? "unknown"} meta={status.message} tone={status.health === "ok" ? "ok" : "neutral"} />
              <KpiTile label="Checks" value={`${ready}/${checks.length}`} meta="reported ok by the controller" tone={ready === checks.length ? "ok" : "neutral"} />
              <KpiTile label="Last check" value={checkedAt} meta="from the controller status source" tone="neutral" />
            </section>
            <PanelBox className="setup-ledger" aria-busy={status.state === "loading"}>
              <div className="setup-panel-head"><h2>Cluster readiness</h2><span>{checkedAt}</span></div>
              {checks.map((check) => (
                <article className="setup-ledger-row" key={check.key}>
                  <span className={`setup-ledger-mark is-${check.state === "done" ? "done" : "pending"}`} aria-hidden="true">{check.state === "done" ? "✓" : "•"}</span>
                  <div><strong>{check.name}</strong><p>{check.detail}</p></div>
                  <Chip status={check.state === "done" ? "done" : check.state === "blocked" ? "error" : check.state === "attention" ? "waiting" : "default"}>{check.state === "done" ? "ready" : check.state === "blocked" ? "error" : check.state === "attention" ? "degraded" : "not reported"}</Chip>
                </article>
              ))}
            </PanelBox>
          </>
        )}
      </SetupGate>
      <div className="setup-callout"><strong>Backup remains mandatory.</strong><span>Deleting minikube removes its local PV data. Keep the nightly backup target mounted before starting tasks.</span></div>
    </SetupLayout>
  );
}
