import { expect, test } from "bun:test";
import { groupFailures } from "./group-failures";
import { applyFilters, DEFAULT_FILTERS } from "./board-filters";
import { sandboxCards, type SandboxTaskLike } from "./sandbox-cards";
import type { BoardCard } from "../dto/board";

function task(id: string, overrides: Partial<SandboxTaskLike> = {}): SandboxTaskLike {
  return { id, repo: "example/repo", issue: 1, state: "failed", reason: `failure ${id}`, ...overrides };
}

function cardsFor(tasks: SandboxTaskLike[]): BoardCard[] {
  return sandboxCards("host", "Host", tasks.map(({ children, ...row }) => row), 0);
}

const parent = task("parent", { children: [{ task_id: "child" }, { task_id: null }] });
const child = task("child");
const retry = task("retry", { attempt_history: [{ task_id: "parent" }] });

test("keeps order and all nested failure details without changing input cards", () => {
  const updated = "2026-01-01T00:00:00Z";
  const tasks = [task("leaf", { updated }), task("unrelated"), parent, task("child", { children: [{ task_id: "leaf" }] })];
  const cards = cardsFor(tasks);
  const before = structuredClone(cards);
  const grouped = groupFailures(tasks, cards);
  expect(grouped.map((card) => card.id)).toEqual(["unrelated", "parent"]);
  expect(grouped[1]?.related_failures).toEqual(cards.filter((card) => card.id === "leaf" || card.id === "child"));
  expect(cards).toEqual(before);
});

test("follows superseded parents transitively and accepts converging history paths", () => {
  const latest = task("latest", { attempt_history: [{ task_id: "retry" }] });
  for (const root of [latest, { ...latest, attempt_history: [{ task_id: "retry" }, { task_id: "parent" }] }]) {
    const tasks = [child, root, retry, parent];
    const cards = cardsFor(tasks);
    const grouped = groupFailures(tasks, cards);
    expect(grouped.map((card) => card.id)).toEqual(["latest"]);
    expect(grouped[0]?.related_failures).toEqual(cards.slice(0, 1));
  }
});

test("link filters match each task independently and keep its own action target", () => {
  const tasks = [{ ...parent, issue_url: "issue" }, { ...child, pr_url: "pr", title: "Child task" }];
  const grouped = sandboxCards("host", "Host", tasks);
  const [root, linked] = cardsFor(tasks);
  if (!root || !linked) { throw new Error("Missing failure cards"); }
  expect(grouped).toHaveLength(1);
  expect(applyFilters(grouped, { ...DEFAULT_FILTERS, pr: "has" })).toEqual([linked]);
  expect(applyFilters(grouped, { ...DEFAULT_FILTERS, issue: "none" })).toEqual([linked]);
  expect(applyFilters(grouped, { ...DEFAULT_FILTERS, pr: "none", issue: "has" })).toEqual([root]);
  expect(applyFilters(grouped, { ...DEFAULT_FILTERS, pr: "has", issue: "has" })).toEqual([]);
  expect(applyFilters(grouped, { ...DEFAULT_FILTERS, source: "run", pr: "has" })).toEqual([]);
});

test("test repo filtering never hides a public child or discloses a test child", () => {
  for (const isTest of [true, false]) {
    const tasks = [{ ...parent, isTest }, { ...child, isTest: !isTest }];
    const cards = sandboxCards("host", "Host", tasks);
    expect(applyFilters(cards, DEFAULT_FILTERS, false)).toEqual(cardsFor(tasks).filter((card) => !card.test_repo));
  }
});

test("keeps failures separate for ambiguous, cyclic or mismatched links", () => {
  for (const tasks of [
    [parent, child, task("other", { children: parent.children })],
    [parent, child, retry, task("other", { attempt_history: retry.attempt_history })],
    [parent, task("child", { children: [{ task_id: "parent" }] })],
    [child, retry, { ...parent, attempt_history: [{ task_id: "retry" }] }, task("other", { attempt_history: retry.attempt_history })],
    [parent, task("child", { repo: "example/other" })],
    [parent, task("child", { issue: 2 })],
    [parent, child, { ...retry, issue: 2 }],
  ]) {
    const cards = cardsFor(tasks);
    expect(groupFailures(tasks, cards)).toEqual(cards);
  }
});

test("requires a visible parent on the same host", () => {
  const tasks = [parent, child];
  const cards = cardsFor(tasks);
  expect(groupFailures(tasks, cards.slice(1))).toEqual(cards.slice(1));
  const mixed = cards.map((card) => card.id === child.id ? { ...card, group: "elsewhere" } : card);
  expect(groupFailures(tasks, mixed)).toEqual(mixed);
});

test("does not fold into or hide non-failed cards", () => {
  const failed = [parent, child];
  for (const id of [parent.id, child.id]) {
    const cards: BoardCard[] = cardsFor(failed).map((card) => card.id === id ? { ...card, column: "needs-me" } : card);
    expect(groupFailures(failed, cards)).toEqual(cards);
  }
  for (const state of ["pr-open", "running", "waiting-quota", "queued", "cancelled", "done"]) {
    for (const tasks of [[parent, { ...child, state }], [{ ...parent, state }, child], [parent, child, { ...retry, state }]]) {
      const cards = cardsFor(tasks);
      expect(groupFailures(tasks, cards)).toEqual(cards);
    }
  }
});
