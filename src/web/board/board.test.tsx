import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../test/dom";
import type { BoardCard } from "../../shared/dto/board";

const uninstall = installDom();
const { fireEvent, render, screen, waitFor, cleanup } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { api } = await import("../api/client");
const { BoardPage } = await import("./BoardPage");
const { ToastProvider } = await import("../components/Toast");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { NAV_LINKS, parseRoute, SECTION_HREF } = await import("../router/route");

const card = (id: string, column: BoardCard["column"], source: BoardCard["source"] = "run"): BoardCard => ({
  id, source, group: "r1", group_title: "Run one", label: `label-${id}`, summary: `sum-${id}`, column, status: "x",
  duration_ms: 120_000, issue_url: "https://github.com/a/b/issues/1", pr_url: null, pr_state: "unknown", updated: null,
});
const original = api.request.bind(api);
afterEach(() => { cleanup(); window.location.hash = ""; api.request = original; localStorage.clear(); });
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
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><BoardPage /></ConfirmProvider></ToastProvider></QueryClientProvider>);
};

describe("BoardPage", () => {
  test("seven columns, cards, sandbox task, hide done persists, modal lazy-loads", async () => {
    mockApi([card("a", "done"), card("b", "needs-me")]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(3));
    expect(document.querySelectorAll(".board-col").length).toBe(7);
    expect(screen.getByText("sandbox task")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Hide done & cancelled"));
    expect(document.querySelectorAll(".board-col").length).toBe(5);
    expect(document.querySelector('[data-column="cancelled"]')).toBeNull();
    expect(localStorage.getItem("orch.board.hideDone")).toBe("1");
    fireEvent.click(screen.getByLabelText("Hide done & cancelled"));
    fireEvent.click(screen.getByText("label-a"));
    await waitFor(() => expect(screen.getByText("FULL HANDOFF")).toBeTruthy());
  });
  test("done age: default 7d, old done hidden, hide done keeps age, persists per board", async () => {
    const old = { ...card("old", "done"), updated: new Date(Date.now() - 10 * 86_400_000).toISOString() };
    mockApi([old, card("unknown", "done"), card("n", "open")]);
    const first = view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(3));
    expect(screen.queryByText("label-old")).toBeNull();
    expect(screen.getByText("label-unknown")).toBeTruthy();
    fireEvent.click(screen.getByText("30 days"));
    expect(screen.getByText("label-old")).toBeTruthy();
    expect(localStorage.getItem("orch.board.doneAge.v1")).toBe("30d");
    expect(localStorage.getItem("orch.sandboxBoard.doneAge.v1")).toBeNull();
    fireEvent.click(screen.getByLabelText("Hide done & cancelled"));
    fireEvent.click(screen.getByLabelText("Hide done & cancelled"));
    expect(localStorage.getItem("orch.board.doneAge.v1")).toBe("30d");
    first.unmount();
    view();
    await waitFor(() => expect(screen.getByText("label-old")).toBeTruthy());
  });
  test("source filter", async () => {
    mockApi([card("a", "done")]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(2));
    fireEvent.click(screen.getByLabelText("Source filter"));
    fireEvent.click(screen.getByText("Sandbox tasks"));
    expect(screen.getAllByTestId("board-card").length).toBe(1);
  });
  test("unreachable host shows a notice, board still renders", async () => {
    mockApi([card("a", "open")], true);
    view();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not reach"));
    expect(screen.getAllByTestId("board-card").length).toBe(1);
  });
});

describe("link filters and run cards", () => {
  test("PR Has not hides linked cards, shows count, Clear resets, choice persists", async () => {
    mockApi([card("a", "open"), { ...card("b", "open"), pr_url: "https://github.com/a/b/pull/1" }]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(3));
    fireEvent.click(screen.getByText("Has not", { selector: '[aria-label="Pull request filter"] *' }));
    expect(screen.getAllByTestId("board-card").length).toBe(2);
    expect(screen.getByText("1 hidden by filters")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("orch.board.linkFilters.v1") ?? "").pr).toBe("none");
    fireEvent.click(screen.getByText("Clear"));
    expect(screen.getAllByTestId("board-card").length).toBe(3);
  });
  test("run card renders and the Runs source option shows only run cards", async () => {
    const rc = { ...card("r1", "in-progress", "run-card"), label: "My run", run: { done: 1, running: 2, failed: 0, total: 3, started: null, run_status: "running" } };
    mockApi([rc, card("a", "open")]);
    view();
    await waitFor(() => expect(screen.getByText("My run")).toBeTruthy());
    expect(screen.getByText(/1 done · 2 running · 0 failed/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Source filter"));
    fireEvent.click(screen.getByText("Runs"));
    expect(screen.getAllByTestId("board-card").length).toBe(1);
  });
});

describe("Sandbox Board preset", () => {
  test("source is locked to sandbox tasks and hidden; hide done uses its own key", async () => {
    mockApi([card("a", "done"), card("b", "open")]);
    localStorage.setItem("orch.board.source", "run");
    localStorage.setItem("orch.board.hideDone", "1");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ConfirmProvider><BoardPage preset="sandbox" /></ConfirmProvider></QueryClientProvider>);
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(1));
    expect(screen.queryByLabelText("Source filter")).toBeNull();
    expect(document.querySelectorAll(".board-col").length).toBe(7);
    fireEvent.click(screen.getByLabelText("Hide done & cancelled"));
    expect(document.querySelectorAll(".board-col").length).toBe(5);
    expect(localStorage.getItem("orch.sandboxBoard.hideDone")).toBe("1");
    expect(localStorage.getItem("orch.board.source")).toBe("run");
    cleanup();
    localStorage.removeItem("orch.board.hideDone");
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(2));
    expect(document.querySelectorAll(".board-col").length).toBe(7);
  });
  test("route", () => {
    expect(parseRoute("#/sandbox/board")).toEqual({ kind: "sandbox", screen: "board" });
  });
});

test("route and nav", () => {
  expect(parseRoute("#/board")).toEqual({ kind: "board" });
  expect(SECTION_HREF.board).toBe("#/board");
  expect(NAV_LINKS.map((l) => l.href).indexOf("#/board")).toBe(1);
});

test("banner logic: 404 is no sandbox, other failures name the host", async () => {
  const { taskOutcome } = await import("./queries");
  expect(taskOutcome("local", "This host", { kind: "error", status: 404 }).failed).toBeNull();
  expect(taskOutcome("w", "Windows PC", { kind: "network" }).failed).toBe("Windows PC");
  expect(taskOutcome("w", "Windows PC", { kind: "error", status: 502 }).failed).toBe("Windows PC");
  const { visibleColumns } = await import("./board-prefs");
  expect(visibleColumns(true)).toEqual(["open", "in-progress", "stalled", "needs-me", "failed"]);
  expect(visibleColumns(false).length).toBe(7);
});

describe("taskOutcome kinds", () => {
  test("unchanged keeps cards, invalid shows the schema error, neither is unreachable", async () => {
    const { taskOutcome } = await import("./queries");
    const u = taskOutcome("w", "Windows PC", { kind: "unchanged" });
    expect(u.failed).toBeNull();
    expect(u.keep).toBe(true);
    const i = taskOutcome("w", "Windows PC", { kind: "invalid", message: "unexpected response: bad shape" });
    expect(i.failed).toBeNull();
    expect(i.invalid).toContain("bad shape");
    expect(taskOutcome("w", "Windows PC", { kind: "ok", body: { tasks: [] } }).failed).toBeNull();
  });
  test("all hosts answering shows no banner; invalid shows the schema message", async () => {
    mockApi([card("a", "open")]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("card popup", () => {
  test("run card: deep link opens it, backdrop click and Close close it, full-page link", async () => {
    mockApi([card("a", "open")]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(2));
    fireEvent.click(screen.getByText("label-a"));
    expect(window.location.hash).toBe("#/board?card=run:r1:a");
    const modal = await screen.findByTestId("board-modal");
    expect(screen.getByText("Open full page").closest("a")?.getAttribute("href")).toBe("#/run/r1");
    expect(modal.querySelector(".ref-link")).toBeTruthy();
    fireEvent.click(modal);
    await waitFor(() => expect(window.location.hash).toBe("#/board"));
    await waitFor(() => expect(screen.queryByTestId("board-modal")).toBeNull());
    window.location.hash = "#/board?card=run:r1:a";
    await screen.findByTestId("board-modal");
    fireEvent.click(screen.getByText("Close"));
    await waitFor(() => expect(screen.queryByTestId("board-modal")).toBeNull());
  });
  test("sandbox card: popup shows summary and the task detail component", async () => {
    mockApi([]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(1));
    fireEvent.click(screen.getByTestId("board-card"));
    await screen.findByTestId("board-modal");
    expect(screen.getByText("Open full page").closest("a")?.getAttribute("href")).toBe("#/sandbox/tasks?task=t1");
    expect(document.querySelector(".sbx-embedded")).toBeTruthy();
  });
  test("card text wraps inside the card: CSS rules and title tooltips", async () => {
    const css = await Bun.file(new URL("./board.css", import.meta.url)).text();
    expect(css).toContain(".board-card-label");
    expect(css).toMatch(/\.board-card-group[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.board-card \.ref-link > span \{[^}]*white-space: normal/);
    mockApi([{ ...card("a", "open"), group_title: "agent-sandbox: implement the whole plan" }]);
    view();
    await waitFor(() => expect(screen.getAllByTestId("board-card").length).toBe(2));
    expect(document.querySelector('[title="agent-sandbox: implement the whole plan"]')).toBeTruthy();
  });
});

describe("SummaryText", () => {
  test("plain stays plain; markdown renders with PR links", async () => {
    const { SummaryText } = await import("./BoardTraceModal");
    const a = render(<SummaryText text="just words" repo="o/r" />);
    expect(a.container.querySelector(".board-plain")?.textContent).toBe("just words");
    cleanup();
    render(<SummaryText text={"## Done\n\n- PR #251, merged"} repo="o/r" />);
    await waitFor(() => expect(document.querySelector("a.ref-link")?.getAttribute("href")).toBe("https://github.com/o/r/pull/251"));
    expect(document.querySelector("h2")?.textContent).toBe("Done");
  });
});

describe("card actions", () => {
  test("Retry in Failed, Start for run nodes in Open, nothing elsewhere", async () => {
    const { cardAction } = await import("./board-actions");
    expect(cardAction(card("a", "failed"))).toBe("retry");
    expect(cardAction(card("b", "failed", "sandbox"))).toBe("retry");
    expect(cardAction(card("c", "open"))).toBe("start");
    expect(cardAction(card("d", "open", "sandbox"))).toBeNull();
    expect(cardAction(card("e", "needs-me"))).toBeNull();
  });

  test("card Retry calls node retry and does not open the card", async () => {
    mockApi([card("a", "failed")]);
    const calls: string[] = [];
    const inner = api.request;
    (api as any).request = async (m: string, p: string, s: unknown, o: unknown) => { if (m === "POST") calls.push(p); return m === "POST" ? { kind: "ok", etag: null, body: { ok: true } } : (inner as any)(m, p, s, o); };
    view();
    await waitFor(() => expect(screen.getByText("Retry")).toBeTruthy());
    expect(screen.getByText("Retry all")).toBeTruthy();
    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() => expect(calls.some((p) => p.endsWith("/runs/r1/nodes/a/retry"))).toBe(true));
    expect(["", "#/board"]).toContain(window.location.hash);
  });
});

describe("card kind and repo reference", () => {
  test("issue and PR chips show the kind word and owner/repo#n linked", async () => {
    const both: BoardCard = { ...card("k1", "open"), issue_url: "https://github.com/barnuri/herdr-vscode/issues/47", pr_url: "https://github.com/barnuri/herdr-vscode/pull/48" };
    mockApi([both]);
    view();
    await waitFor(() => expect(screen.getByText("label-k1")).toBeTruthy());
    const issue = document.querySelector('a.ref-link[data-kind="issue"]');
    const pr = document.querySelector('a.ref-link[data-kind="pr"]');
    expect(issue?.getAttribute("href")).toBe("https://github.com/barnuri/herdr-vscode/issues/47");
    expect(issue?.textContent).toBe("barnuri/herdr-vscode#47");
    expect(pr?.getAttribute("href")).toBe("https://github.com/barnuri/herdr-vscode/pull/48");
    expect(pr?.textContent).toBe("barnuri/herdr-vscode#48");
    expect(issue?.parentElement?.textContent).toBe("issue barnuri/herdr-vscode#47");
    expect(pr?.parentElement?.textContent).toBe("PR barnuri/herdr-vscode#48");
  });
});
