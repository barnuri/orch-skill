import type { SplitView } from "../../../shared/dto/sandbox";

type Child = SplitView["children"][number];
type Subtask = NonNullable<SplitView["plan"]>["subtasks"][number];

/** Status palette key per subtask state. The state word stays visible text. */
export const CHILD_PALETTE: Readonly<Record<Child["state"], string>> = {
  pending: "skipped",
  queued: "skipped",
  running: "waiting",
  succeeded: "done",
  failed: "error",
  cancelled: "skipped",
  skipped: "skipped",
};

export const PARENT_PALETTE: Readonly<Record<SplitView["state"], string>> = {
  planning: "waiting",
  "awaiting-approval": "blocked-user",
  running: "waiting",
  integrating: "waiting",
  succeeded: "done",
  partial: "blocked-user",
  failed: "error",
  cancelled: "skipped",
};

/** Subtasks grouped in columns: a subtask sits one column right of its deepest dependency. */
export function planLayers(subtasks: readonly Subtask[], added: SplitView["added_dependencies"] = []): Subtask[][] {
  const deps = new Map(subtasks.map((task) => [task.id, new Set(task.dependsOn)]));
  for (const extra of added) deps.get(extra.subtask)?.add(extra.after);
  const depth = new Map<string, number>();
  const visit = (id: string, seen: ReadonlySet<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    const next = new Set(seen).add(id);
    const value = Math.max(-1, ...[...(deps.get(id) ?? [])].filter((dep) => deps.has(dep)).map((dep) => visit(dep, next))) + 1;
    depth.set(id, value);
    return value;
  };
  const layers: Subtask[][] = [];
  for (const task of subtasks) (layers[visit(task.id, new Set())] ??= []).push(task);
  return layers.filter((layer) => layer !== undefined);
}

export function durationText(ms: number | null): string {
  if (ms === null) return "-";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** Wall time of the whole split, and the time the subtasks would take one after another. */
export function splitTimings(children: readonly Child[]): { readonly wallMs: number | null; readonly sequentialMs: number } {
  const starts = children.flatMap((child) => (child.started === null ? [] : [Date.parse(child.started)]));
  const ends = children.flatMap((child) => (child.finished === null ? [] : [Date.parse(child.finished)]));
  const sequentialMs = children.reduce((sum, child) => sum + (child.duration_ms ?? 0), 0);
  return { wallMs: starts.length > 0 && ends.length > 0 ? Math.max(...ends) - Math.min(...starts) : null, sequentialMs };
}
