import { useRef, type KeyboardEvent } from "react";
import { SETUP_TAB_LABEL, type SetupTab, type TabStates } from "./setup-tabs";

interface SetupTabsProps {
  readonly tabs: readonly SetupTab[];
  readonly active: SetupTab;
  readonly states: TabStates;
  readonly onSelect: (tab: SetupTab) => void;
}

/** The sticky tab strip of the Setup page. Scrolls sideways on a narrow screen. Arrow keys move the tab. */
export function SetupTabs({ tabs, active, states, onSelect }: SetupTabsProps) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent, index: number): void => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = (index + step + tabs.length) % tabs.length;
    const next = tabs[at];
    if (next === undefined) return;
    onSelect(next);
    refs.current[at]?.focus();
  };
  return (
    <div className="sbx-tabs" role="tablist" aria-label="Setup sections">
      {tabs.map((tab, index) => {
        const state = states[tab];
        const selected = tab === active;
        return (
          <button
            key={tab}
            ref={(node) => { refs.current[index] = node; }}
            type="button"
            role="tab"
            id={`sbx-tab-${tab}`}
            aria-selected={selected}
            aria-controls="sbx-tabpanel"
            tabIndex={selected ? 0 : -1}
            className="sbx-tab"
            data-level={state.level}
            onClick={() => onSelect(tab)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            <span className="sbx-tab-dot" aria-hidden="true" />
            <span>{SETUP_TAB_LABEL[tab]}</span>
            {state.count === null || state.count === 0 ? null : <span className="sbx-tab-count">{state.count}</span>}
            {state.level === "attention" ? <span className="sbx-sr">needs attention</span> : null}
          </button>
        );
      })}
    </div>
  );
}
