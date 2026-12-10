import { useState } from "react";
import { Button, Chip, PanelBox } from "../../components";
import { SetupLayout } from "./SetupLayout";

const REVIEW = [
  { name: "Cluster isolation", detail: "gVisor RuntimeClass, default-deny policy and 6 PVCs", state: "ready" },
  { name: "Model routing", detail: "4 sources connected · private default no-train", state: "ready" },
  { name: "Harness access", detail: "5 of 7 harness logins ready · optional routes remain", state: "attention" },
  { name: "GitHub App", detail: "Minimal permissions · no merge permission", state: "ready" },
  { name: "Repository scope", detail: "3 selected · 1 ruleset still missing", state: "attention" },
] as const;

export function ReviewPage() {
  const [dryRun, setDryRun] = useState<"idle" | "running" | "done">("idle");
  const [started, setStarted] = useState(false);
  return (
    <SetupLayout screen="review" title="Review and launch" demoData subtitle="Confirm the boundary, then create one test issue before the agent accepts work." toolbar={<Chip status="waiting">2 checks need attention</Chip>}>
      <PanelBox className="setup-review-list">
        <div className="setup-panel-head"><h2>Launch checklist</h2><span>read-only review</span></div>
        {REVIEW.map((item) => <article className="setup-review-row" key={item.name}><span className={`setup-review-state is-${item.state}`} aria-hidden="true">{item.state === "ready" ? "✓" : "•"}</span><div><strong>{item.name}</strong><p>{item.detail}</p></div><Chip status={item.state === "ready" ? "done" : "waiting"}>{item.state}</Chip></article>)}
      </PanelBox>
      <section className="setup-dry-run">
        <div><span className="setup-kicker">Last gate</span><h2>Run a disposable task</h2><p>Create a test issue on the selected scratch repo. It proves Job creation, tests, and PR submission without enabling normal intake.</p></div>
        <div className="setup-dry-run-actions"><Button disabled={dryRun === "running"} onClick={() => { setDryRun("running"); window.setTimeout(() => setDryRun("done"), 900); }}>{dryRun === "running" ? "Creating test issue…" : dryRun === "done" ? "Run dry run again" : "Create dry-run issue"}</Button>{dryRun === "done" ? <Chip status="done">PR #42 passed</Chip> : null}</div>
      </section>
      <div className="setup-launch-bar"><div><strong>{started ? "Agent started" : "Ready when you are"}</strong><span>{started ? "The controller is polling trusted owner-labelled issues." : "Normal intake remains off until you start the agent."}</span></div><Button variant="primary" disabled={started || dryRun !== "done"} onClick={() => setStarted(true)}>{started ? "Agent running" : "Start agent"}</Button></div>
    </SetupLayout>
  );
}
