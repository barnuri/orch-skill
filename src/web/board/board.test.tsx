import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../test/dom";
import type { BoardCard } from "../../shared/dto/board";

const uninstall = installDom();
const { fireEvent, render, screen, waitFor, cleanup } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { api } = await import("../api/client");
const { BoardPage } = await import("./BoardPage");
const { NAV_LINKS, parseRoute, SECTION_HREF } = await import("../router/route");

const card = (id: string, column: BoardCard["column"], source: BoardCard["source"] = "run"): BoardCard => ({
  id, source, group: "r1", group_title: "Run one", label: `label-${id}`, summary: `sum-${id}`, column, status: "x",
  duration_ms: 120_000, issue_url: "https://github.com/a/b/issues/1", pr_url: null, pr_state: "unknown", updated: null,
});
const original = api.request.bind(api);
afterEach(() => { cleanup(); api.request = original; localStorage.clear(); });
afterAll(uninstall);

function mockApi(cards: BoardCard[], failTasks = false): void {
  (api as any).request = async (_m: string, path: string) => {
    if (path.startsWith("/api/board")) return { kind: "ok", etag: null, body: { generated_at: "", cards } };
    if (path.endsWith("/trace")) return { kind: "ok", etag: null, body: { run_id: "r1", node: "a", status: "done", handoff: "FULL HANDOFF", result_reason: null, error: null, attempts: [], log_tail: [] } };
    if (path.includes("/sandbox/tasks")) return failTasks ? { kind: "network" } : { kind: "ok", etag: null, body: { tasks: [{ id: "t1", repo: "o/r", state: "queued", attempts: 0 }] } };
    return { kind: "network" };
  };
}
const view = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><BoardPage /></QueryClientProvider>);
};

describe("BoardPage", () => {
  test("six columns, cards, sandbox task, hide done persists, modal lazy-loads", async () => {
    mockApi([card("a", "done"), card("b", "needs-me")]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(3));
    expect(document.querySelectorAll(".board-col").length).toBe(6);
    expect(screen.getByText("sandbox task")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Hide done"));
    expect(document.querySelectorAll(".board-col").length).toBe(5);
    expect(localStorage.getItem("orch.board.hideDone")).toBe("1");
    fireEvent.click(screen.getByLabelText("Hide done"));
    fireEvent.click(screen.getByText("label-a"));
    await waitFor(() => expect(screen.getByText("FULL HANDOFF")).toBeTruthy());
  });
  test("source filter", async () => {
    mockApi([card("a", "done")]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(2));
    fireEvent.change(screen.getByLabelText("Source filter"), { target: { value: "sandbox" } });
    expect(screen.getAllByTestId("board-card").length).toBe(1);
  });
  test("unreachable host shows a notice, board still renders", async () => {
    mockApi([card("a", "open")], true);
    view();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Could not reach"));
    expect(screen.getAllByTestId("board-card").length).toBe(1);
  });
});

test("route and nav", () => {
  expect(parseRoute("#/board")).toEqual({ kind: "board" });
  expect(SECTION_HREF.board).toBe("#/board");
  expect(NAV_LINKS.map((l) => l.href).indexOf("#/board")).toBe(1);
});
