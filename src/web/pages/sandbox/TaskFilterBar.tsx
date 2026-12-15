import type { SandboxTask } from "../../../shared/dto/sandbox";
import { SearchField } from "../../components";
import {
  chipActive, chipCount, distinct, EMPTY_FILTERS, FILTER_CHIPS, hasActiveFilters, taskSource, toggleChip,
  type TaskFilters, type TaskLinks,
} from "./task-filters";

interface FilterSelectProps {
  readonly label: string;
  readonly value: string | null;
  readonly options: readonly string[];
  readonly onChange: (value: string | null) => void;
}

function FilterSelect({ label, value, options, onChange }: FilterSelectProps) {
  // A value from the URL that no task has yet stays selectable, so a shared link never shows a blank box.
  const all = value !== null && !options.includes(value) ? [value, ...options] : options;
  return (
    <label className="tf-select">
      <span className="sr-only">{label}</span>
      <select className="sandbox-input" aria-label={label} value={value ?? ""} onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}>
        <option value="">{label}: all</option>
        {all.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  );
}

/** Chips with live counts, the repo/source/policy dropdowns, the text search and Clear filters. */
export function TaskFilterBar({ tasks, filters, links, onChange }: { readonly tasks: readonly SandboxTask[]; readonly filters: TaskFilters; readonly links: TaskLinks; readonly onChange: (next: TaskFilters) => void }) {
  return (
    <section className="tf-bar" aria-label="Task filters">
      <ul className="tf-chips" aria-label="Quick filters">
        {FILTER_CHIPS.map((chip) => {
          const active = chipActive(filters, chip);
          return (
            <li key={chip.id}>
              <button type="button" className="tf-chip" aria-pressed={active} data-chip={chip.id} onClick={() => onChange(toggleChip(filters, chip))}>
                {chip.label} <span className="tf-count">{chipCount(tasks, filters, links, chip)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="tf-controls">
        <FilterSelect label="Repo" value={filters.repo} options={distinct(tasks, (task) => task.repo)} onChange={(repo) => onChange({ ...filters, repo })} />
        <FilterSelect label="Source" value={filters.source} options={distinct(tasks, taskSource)} onChange={(source) => onChange({ ...filters, source })} />
        <FilterSelect label="Policy" value={filters.policy} options={["no-train", "may-train"]} onChange={(policy) => onChange({ ...filters, policy: policy as TaskFilters["policy"] })} />
        <SearchField value={filters.q} label="Search tasks" placeholder="Search repo, issue, reason" onChange={(q) => onChange({ ...filters, q })} />
        {hasActiveFilters(filters) ? <button type="button" className="btn" onClick={() => onChange(EMPTY_FILTERS)}>Clear filters</button> : null}
      </div>
    </section>
  );
}
