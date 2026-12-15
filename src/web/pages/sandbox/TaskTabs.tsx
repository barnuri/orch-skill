import { TASK_TABS, tasksHash, type TaskFilters, type TaskTab } from "./task-filters";

const LABELS: Readonly<Record<TaskTab, string>> = { tasks: "Tasks", live: "Live work", needs: "Needs you" };

/** The tab strip of the Tasks page. Each tab is a link to its own route, so a tab can be shared. */
export function TaskTabs({ active, counts, filters }: { readonly active: TaskTab; readonly counts: Readonly<Record<TaskTab, number>>; readonly filters: TaskFilters }) {
  return (
    <nav className="tt-tabs" role="tablist" aria-label="Task views">
      {TASK_TABS.map((tab) => (
        <a key={tab} role="tab" id={`tt-tab-${tab}`} className="tt-tab" href={tasksHash(tab, filters)} aria-selected={tab === active} aria-controls="tt-panel" data-needs={tab === "needs" && counts.needs > 0}>
          {LABELS[tab]}
          <span className="tt-badge" aria-label={`${counts[tab]} ${tab === "needs" ? "need you" : "tasks"}`}>{counts[tab]}</span>
        </a>
      ))}
    </nav>
  );
}
