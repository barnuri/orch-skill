import { afterEach, expect, test } from "bun:test";
import { sandboxCards } from "../../shared/board/sandbox-cards";
import { installDom } from "../test/dom";
import type { BoardCard } from "../../shared/dto/board";

installDom();
const { cleanup, fireEvent, render, screen, within } = await import("@testing-library/react");
const { ToastProvider } = await import("../components/Toast");
const { hostQueryKey } = await import("../api/hosts");
const { TASKS_KEY } = await import("../pages/sandbox/use-sandbox-tasks");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { BoardPage } = await import("./BoardPage");
const { canAcknowledge } = await import("./acknowledgments");

const [task] = sandboxCards("host", "Host", [{ id: "task", repo: "owner/repo", state: "failed", reason: "unknown failure" }]);
if (!task) { throw new Error("Missing sandbox failure fixture"); }
const failure: BoardCard = task;

function showBoard(cards: BoardCard[]): void {
  cleanup();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["board"], { cards, unreachable: [] });
  client.setQueryData([`${hostQueryKey()}:${TASKS_KEY}:${failure.id}`], { id: failure.id, repo: failure.repo, state: "failed", attempts: 1 });
  render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><BoardPage preset="sandbox" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  window.location.hash = "";
  localStorage.clear();
});

test("acknowledgment persists per host and task, stays out of Retry all and can be undone", () => {
  showBoard([failure]);
  fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));
  expect(screen.queryByTestId("board-card")).toBeNull();
  expect(screen.queryByTestId("board-modal")).toBeNull();
  showBoard([failure, { ...failure, group: "other" }, { ...failure, id: "other" }]);
  expect(screen.getAllByTestId("board-card")).toHaveLength(2);
  showBoard([failure]);
  fireEvent.click(screen.getByLabelText("Show acknowledged failures"));
  expect(screen.queryByText("Retry all")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo acknowledgment" }));
  showBoard([failure]);
  expect(screen.getByText("unknown failure")).toBeTruthy();
});

test("updated, changed or additional child failures reopen the group, reordering does not", () => {
  const child = { ...failure, id: "child", summary: "failure" };
  const sibling = { ...child, id: "sibling" };
  const group = { ...failure, related_failures: [child, sibling] };
  showBoard([group]);
  fireEvent.click(screen.getByText("Acknowledge"));
  showBoard([{ ...group, related_failures: [sibling, child] }]);
  expect(screen.queryByTestId("board-card")).toBeNull();
  const updated = "2026-01-01T00:00:00Z";
  for (const change of [
    { updated }, { summary: "another failure" },
    { related_failures: [{ ...child, updated }, sibling] },
    { related_failures: [...group.related_failures, { ...child, id: "new" }] },
  ]) {
    showBoard([{ ...group, ...change }]);
    expect(screen.getByText("Acknowledge")).toBeTruthy();
  }
});

test("full parent and child reasons version undated failures without storing reason text", () => {
  const prefix = "private detail ".repeat(20);
  const base = { repo: "owner/repo", state: "failed" };
  const group = (parent: string, child: string): BoardCard[] => sandboxCards("host", "Host", [
    { ...base, id: "parent", children: [{ task_id: "child" }], reason: prefix + parent },
    { ...base, id: "child", reason: prefix + child },
  ]);
  showBoard(group("first", "second"));
  fireEvent.click(screen.getByText("Acknowledge"));
  const saved = localStorage.getItem('orch.board.ack.v1:["host","parent"]');
  expect(saved).toBeTruthy();
  expect(saved).not.toContain("private detail");
  showBoard(group("first", "second"));
  expect(screen.queryByTestId("board-card")).toBeNull();
  showBoard(group("changed", "second"));
  expect(screen.getByText("Acknowledge")).toBeTruthy();
  showBoard(group("first", "changed"));
  expect(screen.getByText("Acknowledge")).toBeTruthy();
});

test("Has PR opens the matching child and Has not keeps its parent acknowledged", () => {
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => new Response(null, { status: 404 }), original);
  try {
    const base = { repo: "owner/repo", state: "failed" };
    showBoard(sandboxCards("host", "Host", [
      { ...base, id: "parent", children: [{ task_id: failure.id }] },
      { ...base, id: failure.id, title: "Child task", pr_url: "https://github.com/owner/repo/pull/1" },
    ]));
    fireEvent.click(screen.getByText("Acknowledge"));
    const pr = within(screen.getByLabelText("Pull request filter"));
    fireEvent.click(pr.getByText("Has not"));
    expect(screen.queryByText("Retry all")).toBeNull();
    fireEvent.click(pr.getByText("Has"));
    expect(screen.getByText("1 hidden by filters")).toBeTruthy();
    fireEvent.click(screen.getByText("Child task"));
    expect(screen.getByText("Open full page").closest("a")?.getAttribute("href")).toBe("#/sandbox/tasks?task=task");
  } finally {
    cleanup();
    globalThis.fetch = original;
  }
});

test("the board modal hides task retry until acknowledgment is undone", () => {
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => new Response(null, { status: 404 }), original);
  try {
    showBoard([failure]);
    fireEvent.click(screen.getByText("Acknowledge"));
    fireEvent.click(screen.getByLabelText("Show acknowledged failures"));
    fireEvent.click(screen.getByTestId("board-card"));
    const modal = within(screen.getByTestId("board-modal"));
    expect(modal.getByText("Continue this task")).toBeTruthy();
    expect(modal.queryByText("Retry")).toBeNull();
    fireEvent.click(modal.getByText("Close"));
    fireEvent.click(screen.getByText("Undo acknowledgment"));
    fireEvent.click(screen.getByTestId("board-card"));
    expect(within(screen.getByTestId("board-modal")).getByText("Retry").hasAttribute("disabled")).toBe(false);
  } finally {
    cleanup();
    globalThis.fetch = original;
  }
});

test("only failed sandbox tasks can be acknowledged, never active or unknown states", () => {
  expect(canAcknowledge({ ...failure, column: "needs-me" })).toBe(true);
  expect(canAcknowledge({ ...failure, source: "run" })).toBe(false);
  showBoard([failure]);
  fireEvent.click(screen.getByText("Acknowledge"));
  for (const status of ["running", "queued", "pr-open", "waiting-quota", "unknown"]) {
    showBoard([{ ...failure, status }]);
    expect(screen.getByTestId("board-card")).toBeTruthy();
    expect(screen.queryByText("Acknowledge")).toBeNull();
  }
});
