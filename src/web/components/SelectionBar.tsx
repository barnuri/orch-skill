import type { ReactNode } from "react";
import "./SelectionBar.css";

interface SelectionBarProps {
  summary: ReactNode;
  detail?: ReactNode;
  actions: ReactNode;
}

export function SelectionBar({ summary, detail, actions }: SelectionBarProps) {
  return (
    <div className="selection-bar" role="region" aria-label="Selection actions">
      <div className="selection-bar-copy"><strong>{summary}</strong>{detail === undefined ? null : <span>{detail}</span>}</div>
      <div className="selection-bar-actions">{actions}</div>
    </div>
  );
}
