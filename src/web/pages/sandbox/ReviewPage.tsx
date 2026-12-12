import { useState } from "react";
import { Button, Chip, PanelBox } from "../../components";
import { describeFailure } from "../../api/result";
import { api } from "../../api/client";
import { clusterRowState, dispatcherMetrics, useDispatcherStatus } from "./dispatcher-status";
import type { SandboxCheckState } from "./sandbox-data";
import { SandboxLayout } from "./SandboxLayout";

const DRY_RUN_REPO = "barnuri/agent-sandbox";

interface ReviewRow {
  readonly name: string;
  readonly detail: string;
  readonly state: SandboxCheckState;
}

// Rows other than "Cluster isolation" are still demo data, so the page keeps its "Demo data" label.
const STATIC_REVIEW: readonly ReviewRow[] = [
  { name: "Model routing", detail: "4 sources connected · private default no-train", state: "done" },
  { name: "Harness access", detail: "5 of 7 harness logins ready · optional routes remain", state: "attention" },
  { name: "GitHub App", detail: "Minimal permissions · no merge permission", state: "done" },
  { name: "Repository scope", detail: "3 selected · 1 ruleset still missing", state: "attention" },
];

type DryRun =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "created"; id: string }
  | { kind: "failed"; message: string };

export function ReviewPage() {
  const dispatcher = useDispatcherStatus();
  const cluster = clusterRowState(dispatcher);
  const runtime: readonly ReviewRow[] = dispatcherMetrics(dispatcher).map((metric) => ({
    name: metric.label,
    detail: metric.value,
    state: dispatcher.state === "ready" ? "done" : "pending",
  }));
  const review: readonly ReviewRow[] = [{ name: "Cluster isolation", ...cluster }, ...runtime, ...STATIC_REVIEW];
  const open = review.filter((item) => item.state !== "done").length;
  const [dryRun, setDryRun] = useState<DryRun>({ kind: "idle" });
  const [started, setStarted] = useState(false);
  const createDryRun = async (): Promise<void> => {
    setDryRun({ kind: "running" });
    const stamp = Date.now();
    const result = await api.createIntake({
      kind: "run",
      title: "Sandbox dry run",
      prompt:
        "Disposable sandbox check from the orch Review screen: create a Job, run the tests and submit a pull request on the scratch repo.",
      issue: `sandbox-dry-run-${stamp}`,
      repo: DRY_RUN_REPO,
      trace_id: `sandbox-dry-run-${stamp}`,
      source: "orch-sandbox-review",
      data_policy: "no-train",
    });
    setDryRun(
      result.kind === "ok"
        ? { kind: "created", id: result.body.id }
        : { kind: "failed", message: describeFailure(result, "Test issue was not created") },
    );
  };
  return (
    <SandboxLayout
      screen="review"
      title="Review and launch"
      demoData
      subtitle="Confirm the boundary, then create one test issue before the agent accepts work."
      toolbar={
        <Chip status="waiting">
          {open} {open === 1 ? "check" : "checks"} need attention
        </Chip>
      }
    >
      <PanelBox className="sandbox-review-list">
        <div className="sandbox-panel-head">
          <h2>Launch checklist</h2>
          <span>read-only review</span>
        </div>
        {review.map((item) => (
          <article className="sandbox-review-row" key={item.name}>
            <span
              className={`sandbox-review-state is-${item.state === "done" ? "ready" : "attention"}`}
              aria-hidden="true"
            >
              {item.state === "done" ? "✓" : "•"}
            </span>
            <div>
              <strong>{item.name}</strong>
              <p>{item.detail}</p>
            </div>
            <Chip status={item.state === "done" ? "done" : item.state === "blocked" ? "error" : "waiting"}>
              {item.state === "done" ? "ready" : item.state === "pending" ? "checking" : item.state}
            </Chip>
          </article>
        ))}
      </PanelBox>
      <section className="sandbox-dry-run">
        <div>
          <span className="sandbox-kicker">Last gate</span>
          <h2>Run a disposable task</h2>
          <p>
            Create a test issue on {DRY_RUN_REPO}. It proves Job creation, tests, and PR submission without enabling
            normal intake.
          </p>
        </div>
        <div className="sandbox-dry-run-actions">
          <Button disabled={dryRun.kind === "running"} onClick={() => void createDryRun()}>
            {dryRun.kind === "running"
              ? "Creating test issue…"
              : dryRun.kind === "created"
                ? "Run dry run again"
                : "Create dry-run issue"}
          </Button>
          {dryRun.kind === "created" ? <Chip status="done">Run {dryRun.id} created</Chip> : null}
          {dryRun.kind === "failed" ? <Chip status="error">{dryRun.message}</Chip> : null}
        </div>
      </section>
      <div className="sandbox-launch-bar">
        <div>
          <strong>{started ? "Agent started" : "Ready when you are"}</strong>
          <span>
            {started
              ? "The dispatcher is polling trusted owner-labelled issues."
              : "Normal intake remains off until you start the agent."}
          </span>
        </div>
        <Button variant="primary" disabled={started || dryRun.kind !== "created"} onClick={() => setStarted(true)}>
          {started ? "Agent running" : "Start agent"}
        </Button>
      </div>
    </SandboxLayout>
  );
}
