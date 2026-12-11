import type { ReactNode } from "react";
import "./StepRail.css";

export type StepRailStatus = "done" | "current" | "blocked" | "attention" | "pending";

export interface StepRailItem {
  id: string;
  label: string;
  status: StepRailStatus;
  detail?: ReactNode;
  onSelect?: () => void;
}

interface StepRailProps {
  label?: string;
  steps: readonly StepRailItem[];
}

const STATUS_LABEL: Record<StepRailStatus, string> = {
  done: "Done",
  current: "Current step",
  blocked: "Blocked",
  attention: "Needs attention",
  pending: "Not started",
};

function StepIcon({ status }: { status: StepRailStatus }) {
  return <span className="step-rail-icon" aria-hidden="true">{status === "done" ? "✓" : status === "blocked" ? "!" : ""}</span>;
}

export function StepRail({ label = "Sandbox steps", steps }: StepRailProps) {
  return (
    <nav className="step-rail" aria-label={label}>
      <ol>
        {steps.map((step) => {
          const content = (
            <>
              <StepIcon status={step.status} />
              <span className="step-rail-copy">
                <span className="step-rail-label">{step.label}</span>
                {step.detail === undefined ? null : <span className="step-rail-detail">{step.detail}</span>}
              </span>
              <span className="step-rail-state">{STATUS_LABEL[step.status]}</span>
            </>
          );
          return (
            <li key={step.id} className={`step-rail-item is-${step.status}`} aria-current={step.status === "current" ? "step" : undefined}>
              {step.onSelect === undefined ? <div className="step-rail-row">{content}</div> : <button type="button" className="step-rail-row" onClick={step.onSelect}>{content}</button>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
