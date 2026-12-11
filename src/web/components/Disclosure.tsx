import { useId, useState, type ReactNode } from "react";
import "./Disclosure.css";

interface DisclosureProps {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Disclosure({ label, children, className = "" }: DisclosureProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <section className={`disclosure ${className}`.trim()}>
      <button
        className="disclosure-trigger"
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{label}</span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      <div id={panelId} className="disclosure-panel" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
