import type { BoardCard } from "../dto/board";
import type { SandboxTaskLike } from "./sandbox-cards";

function compatible(a: SandboxTaskLike, b: SandboxTaskLike): boolean {
  return a.repo === b.repo
    && (a.issue == null || b.issue == null || String(a.issue) === String(b.issue))
    && (!a.issue_url || !b.issue_url || a.issue_url === b.issue_url);
}

function failureRoots(tasks: readonly SandboxTaskLike[], cards: BoardCard[]): (id: string) => BoardCard | null {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visible = new Map(cards.map((card) => [card.id, card]));
  const parents = new Map<string, Set<string>>();
  const superseded = new Set<string>();
  function link(id: string, parent: string): void {
    const links = parents.get(id) ?? new Set<string>();
    links.add(parent);
    parents.set(id, links);
  }
  for (const task of tasks) {
    for (const child of task.children ?? []) {
      if (child.task_id) { link(child.task_id, task.id); }
    }
    for (const attempt of task.attempt_history ?? []) {
      if (attempt.task_id === task.id) { continue; }
      superseded.add(attempt.task_id);
      link(attempt.task_id, task.id);
    }
  }

  const roots = new Map<string, BoardCard | null>();
  function resolve(id: string): BoardCard | null {
    if (roots.has(id)) { return roots.get(id) ?? null; }
    // A path back to a pending node invalidates the whole path, even if another branch resolves.
    roots.set(id, null);
    const task = byId.get(id);
    const card = visible.get(id);
    if (!task || (!card && !superseded.has(id))) { return null; }
    if (card && (card.source !== "sandbox" || card.column !== "failed" || card.status !== "failed" || task.state !== "failed")) {
      return null;
    }
    const links = parents.get(id);
    let root: BoardCard | null = links ? null : card ?? null;
    for (const parentId of links ?? []) {
      const parent = byId.get(parentId);
      if (!parent || !compatible(task, parent)) { return null; }
      const candidate = resolve(parentId);
      if (!candidate || (root && root !== candidate) || (card && card.group !== candidate.group)) { return null; }
      const rootTask = byId.get(candidate.id);
      if (!rootTask || !compatible(task, rootTask)) { return null; }
      root = candidate;
    }
    roots.set(id, root);
    return root;
  }
  return resolve;
}

export function groupFailures(tasks: readonly SandboxTaskLike[], cards: BoardCard[]): BoardCard[] {
  if (new Set(cards.map((card) => card.id)).size !== cards.length) { return cards; }
  const resolve = failureRoots(tasks, cards);
  const details = new Map<BoardCard, BoardCard[]>();
  const remaining = cards.filter((card) => {
    const root = resolve(card.id);
    if (!root || root === card || root.test_repo !== card.test_repo) { return true; }
    const failures = details.get(root) ?? [...root.related_failures ?? []];
    const { related_failures, ...child } = card;
    failures.push(child, ...related_failures ?? []);
    details.set(root, failures);
    return false;
  });
  return remaining.map((card) => details.has(card) ? { ...card, related_failures: details.get(card) } : card);
}
