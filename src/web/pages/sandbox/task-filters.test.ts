import { describe, expect, test } from "bun:test";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import {
  applyFilters, chipCount, EMPTY_FILTERS, FILTER_CHIPS, loadSavedFilters, parseFilters, filtersToParams, parseTasksHash,
  saveFilters, taskSource, tasksHash, toggleChip, type FilterChip, type TaskFilters, type TaskLinks,
} from "./task-filters";

const task = (over: Partial<SandboxTask> & { id: string }): SandboxTask => ({ repo: "o/a", state: "done", attempts: 1, issue: 1, pr_url: null, policy: "no-train", model: null, ...over }) as SandboxTask;
const TASKS: SandboxTask[] = [
  task({ id: "t1", state: "pr-open", pr_url: "https://github.com/o/a/pull/3", issue: 10 }),
  task({ id: "t2", state: "failed", issue: 11, reason: "boom", policy: "may-train", sources: [{ kind: "selected", source: "key:gemini:1" }] }),
  task({ id: "t3", state: "running", issue: null, repo: "o/b" }),
  task({ id: "t4", state: "waiting-quota", issue: 12, pr_url: "https://github.com/o/a/pull/4", repo: "o/b", policy: null }),
  task({ id: "t5", state: "queued", issue: null }),
];
const LINKS: TaskLinks = { parents: new Set(["t3"]), children: new Set(["t5", "t1"]) };
const chip = (id: string): FilterChip => FILTER_CHIPS.find((c) => c.id === id) as FilterChip;
const ids = (f: TaskFilters): string[] => applyFilters(TASKS, f, LINKS).map((t) => t.id);

describe("filters", () => {
  test("Has PR and No PR split on pr_url", () => {
    expect(ids({ ...EMPTY_FILTERS, pr: "yes" })).toEqual(["t1", "t4"]);
    expect(ids({ ...EMPTY_FILTERS, pr: "no" })).toEqual(["t2", "t3", "t5"]);
  });
  test("Has issue means an issue number; chat-created tasks have none", () => {
    expect(ids({ ...EMPTY_FILTERS, issue: "yes" })).toEqual(["t1", "t2", "t4"]);
    expect(ids({ ...EMPTY_FILTERS, issue: "no" })).toEqual(["t3", "t5"]);
  });
  test("parents and children come from the links", () => {
    expect(ids({ ...EMPTY_FILTERS, kind: "parent" })).toEqual(["t3"]);
    expect(ids({ ...EMPTY_FILTERS, kind: "child" })).toEqual(["t1", "t5"]);
  });
  test("filters combine", () => {
    expect(ids({ ...EMPTY_FILTERS, pr: "yes", issue: "yes", repo: "o/b" })).toEqual(["t4"]);
    expect(ids({ ...EMPTY_FILTERS, kind: "child", state: "queued" })).toEqual(["t5"]);
    expect(ids({ ...EMPTY_FILTERS, pr: "yes", state: "failed" })).toEqual([]);
  });
  test("policy treats a missing policy as may-train", () => {
    expect(ids({ ...EMPTY_FILTERS, policy: "may-train" })).toEqual(["t2", "t4"]);
    expect(ids({ ...EMPTY_FILTERS, policy: "no-train" })).toEqual(["t1", "t3", "t5"]);
  });
  test("source comes from the selected step and text search matches repo, id, issue and reason", () => {
    expect(taskSource(TASKS[1] as SandboxTask)).toBe("gemini");
    expect(ids({ ...EMPTY_FILTERS, source: "gemini" })).toEqual(["t2"]);
    expect(ids({ ...EMPTY_FILTERS, q: "boom" })).toEqual(["t2"]);
    expect(ids({ ...EMPTY_FILTERS, q: "#12" })).toEqual(["t4"]);
    expect(ids({ ...EMPTY_FILTERS, q: "O/B" })).toEqual(["t3", "t4"]);
  });
});

describe("chip counts", () => {
  test("each chip counts the tasks that pass the other filters", () => {
    expect(chipCount(TASKS, EMPTY_FILTERS, LINKS, chip("all"))).toBe(5);
    expect(chipCount(TASKS, EMPTY_FILTERS, LINKS, chip("failed"))).toBe(1);
    expect(chipCount(TASKS, EMPTY_FILTERS, LINKS, chip("has-pr"))).toBe(2);
    const onB = { ...EMPTY_FILTERS, repo: "o/b" };
    expect(chipCount(TASKS, onB, LINKS, chip("all"))).toBe(2);
    expect(chipCount(TASKS, onB, LINKS, chip("has-pr"))).toBe(1);
    expect(chipCount(TASKS, { ...EMPTY_FILTERS, state: "failed" }, LINKS, chip("running"))).toBe(1);
  });
  test("a second click on the active chip clears it", () => {
    const on = toggleChip(EMPTY_FILTERS, chip("has-pr"));
    expect(on.pr).toBe("yes");
    expect(toggleChip(on, chip("has-pr")).pr).toBeNull();
    expect(toggleChip(toggleChip(EMPTY_FILTERS, chip("failed")), chip("all")).state).toBeNull();
  });
});

describe("URL and storage round trip", () => {
  const full: TaskFilters = { state: "failed", pr: "no", issue: "yes", kind: "child", dismissed: "yes", test: "no", repo: "o/a", source: "gemini", policy: "may-train", q: "a b&c" };
  test("filters survive the query string", () => {
    expect(parseFilters(filtersToParams(full))).toEqual(full);
    expect(parseFilters("")).toEqual(EMPTY_FILTERS);
    expect(parseFilters("state=nonsense&pr=maybe")).toEqual(EMPTY_FILTERS);
  });
  test("the hash carries the tab, filters and the open task", () => {
    expect(tasksHash("tasks", EMPTY_FILTERS)).toBe("#/sandbox/tasks");
    expect(tasksHash("live", EMPTY_FILTERS)).toBe("#/sandbox/tasks/live");
    const hash = tasksHash("tasks", full, "t-9");
    expect(parseTasksHash(hash)).toEqual({ tab: "tasks", filters: full, task: "t-9", hasFilterParams: true });
    expect(parseTasksHash("#/sandbox/tasks/needs").tab).toBe("needs");
    expect(parseTasksHash("#/sandbox/tasks/bogus").tab).toBe("tasks");
    expect(parseTasksHash("#/sandbox/tasks?state=failed")).toMatchObject({ tab: "tasks", hasFilterParams: true, filters: { state: "failed" } });
  });
  test("localStorage keeps the last filters", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    saveFilters(storage, full);
    expect(loadSavedFilters(storage)).toEqual(full);
    expect(loadSavedFilters(undefined)).toEqual(EMPTY_FILTERS);
  });
});

test("Closed groups legacy and new dismissals with rejections, not failures or cancellations", () => {
  const tasks = [
    task({ id: "old", state: "failed", dismissed: { by: "owner", at: "today" } }),
    task({ id: "new", state: "dismissed" }),
    task({ id: "rejected", state: "rejected" }),
    task({ id: "failed", state: "failed" }),
    task({ id: "cancelled", state: "cancelled" }),
  ];
  const closed = toggleChip(EMPTY_FILTERS, chip("closed"));
  expect(parseTasksHash(tasksHash("tasks", closed)).filters.state).toBe("closed");
  expect(applyFilters(tasks, closed, LINKS).map((row) => row.id)).toEqual(["old", "new", "rejected"]);
  expect(chipCount(tasks, EMPTY_FILTERS, LINKS, chip("failed"))).toBe(1);
  expect(chipCount(tasks, EMPTY_FILTERS, LINKS, chip("dismissed"))).toBe(2);
  expect(applyFilters(tasks, parseFilters("state=dismissed"), LINKS)).toHaveLength(2);
});
