import { useState } from "react";
import { Button, Chip, KpiTile, PanelBox } from "../../components";
import { SetupLayout } from "./SetupLayout";

const CHECKS = [
  { name: "Minikube API", detail: "minikube reachable at 127.0.0.1:32771", state: "done" },
  { name: "gVisor RuntimeClass", detail: "runtimeclass/gvisor accepts sandboxed Jobs", state: "done" },
  { name: "NetworkPolicy", detail: "Calico enforces default-deny and DNS egress", state: "done" },
  { name: "Persistent volumes", detail: "6 of 6 claims bound · 148 GiB available", state: "done" },
] as const;

export function ClusterPage() {
  const [checking, setChecking] = useState(false);
  return (
    <SetupLayout screen="cluster" title="Cluster" demoData subtitle="Verify the Kubernetes boundary and durable storage before enabling tasks." toolbar={<Button disabled={checking} onClick={() => { setChecking(true); window.setTimeout(() => setChecking(false), 700); }}>{checking ? "Checking…" : "Re-check cluster"}</Button>}>
      <section className="setup-kpis" aria-label="Cluster summary">
        <KpiTile label="Runtime" value="gVisor" meta="containerd · minikube" tone="ok" />
        <KpiTile label="Policies" value="4/4" meta="enforced in agent-workers" tone="ok" />
        <KpiTile label="Storage" value="100%" meta="6 claims bound" tone="ok" />
      </section>
      <PanelBox className="setup-ledger" aria-busy={checking}>
        <div className="setup-panel-head"><h2>Cluster readiness</h2><span>last checked just now</span></div>
        {CHECKS.map((check) => (
          <article className="setup-ledger-row" key={check.name}>
            <span className="setup-ledger-mark is-done" aria-hidden="true">✓</span>
            <div><strong>{check.name}</strong><p>{check.detail}</p></div>
            <Chip status="done">{checking ? "checking" : "ready"}</Chip>
          </article>
        ))}
      </PanelBox>
      <div className="setup-callout"><strong>Backup remains mandatory.</strong><span>Deleting minikube removes its local PV data. Keep the nightly backup target mounted before starting tasks.</span></div>
    </SetupLayout>
  );
}
