import { useRef, type KeyboardEvent } from "react";
import { SUB_TAB_LABEL } from "./setup-subtabs";

interface SubTabsProps {
  readonly label: string;
  readonly subs: readonly string[];
  readonly active: string;
  readonly onSelect: (sub: string) => void;
}

/** The compact pill strip under the Setup tab strip. Scrolls sideways on a narrow screen. Arrow keys move the pill. */
export function SubTabs({ label, subs, active, onSelect }: SubTabsProps) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent, index: number): void => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = (index + step + subs.length) % subs.length;
    const next = subs[at];
    if (next === undefined) return;
    onSelect(next);
    refs.current[at]?.focus();
  };
  return (
    <div className="sbx-subtabs" role="tablist" aria-label={label}>
      {subs.map((sub, index) => (
        <button
          key={sub}
          ref={(node) => { refs.current[index] = node; }}
          type="button"
          role="tab"
          id={`sbx-sub-${sub}`}
          aria-selected={sub === active}
          tabIndex={sub === active ? 0 : -1}
          className="sbx-subtab"
          onClick={() => onSelect(sub)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {SUB_TAB_LABEL[sub] ?? sub}
        </button>
      ))}
    </div>
  );
}
