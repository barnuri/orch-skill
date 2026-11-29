import { useState } from "react";
import type { RunProjection } from "../../../skills/orch/core/runs/projection";

export const NEXT_OPEN_KEY: string = "orch.run.next.open";

function readOpen(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(NEXT_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(NEXT_OPEN_KEY, open ? "1" : "0");
    }
  } catch {
    // Storage can be blocked; the panel still toggles for this page view.
  }
}

export function NextActions({ actions, onSelect }: { actions: RunProjection["next_actions"]; onSelect?: (id: string) => void }) {
  const [expanded, setExpanded] = useState<boolean>(readOpen);
  if (actions.length === 0) {
    return null;
  }
  const toggle = () => {
    setExpanded((previous) => {
      writeOpen(!previous);
      return !previous;
    });
  };
  return (
    <section className="run-next requirements-panel" aria-label="Next actions" data-expanded={expanded}>
      <h2>
        <button type="button" className="requirements-toggle" aria-expanded={expanded} onClick={toggle}>
          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span> Next
        </button>
      </h2>
      {expanded ? (
        <>
          <ol>
            {actions.slice(0, 5).map((a, i) => (
              <li key={i} data-kind={a.kind}>
                {a.node !== null ? (
                  <button type="button" className="chip" onClick={() => onSelect?.(a.node ?? "")}>
                    {a.node}
                  </button>
                ) : null}{" "}
                {a.text}
              </li>
            ))}
          </ol>
          {actions.length > 5 ? <p className="muted">{actions.length - 5} more in the projection</p> : null}
        </>
      ) : null}
    </section>
  );
}
