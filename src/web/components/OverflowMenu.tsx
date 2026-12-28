import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import "./overlays.css";

interface OverflowMenuProps {
  /** Accessible name and tooltip of the trigger. */
  label: string;
  /** The menu items: buttons, links or controls. Always rendered, hidden by CSS while closed. */
  children: ReactNode;
  className?: string;
  /** Marks the trigger when something inside is active (for example a live voice chat). */
  active?: boolean;
  align?: "start" | "end";
  /** Opens the panel above the trigger (use at the bottom of a screen). */
  up?: boolean;
}

/** A "⋯" button that opens a small panel. Closes on outside click, Escape, or a click on an item. */
export function OverflowMenu({ label, children, className, active = false, align = "end", up = false }: OverflowMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) {
      return;
    }
    const away = (event: MouseEvent): void => {
      if (root.current !== null && !root.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className={["ovm", className ?? ""].filter(Boolean).join(" ")} ref={root}>
      <button
        ref={trigger}
        type="button"
        className={`icon-btn ovm-trigger${active ? " is-on" : ""}`}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => { setOpen((v) => !v); }}
      >
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
      </button>
      <div
        id={id}
        role="group"
        aria-label={label}
        className="ovm-panel"
        data-open={open || undefined}
        data-align={align}
        data-up={up || undefined}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, a") !== null) {
            setOpen(false);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
