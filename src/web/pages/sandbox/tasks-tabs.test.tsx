import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SandboxPage } = await import("./SandboxPage");
const { FILTER_STORAGE_KEY } = await import("./task-filters");

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SOURCE = { id: "agent-dispatcher", name: "agent-sandbox", url: "http://c/status", timeout_ms: 5000, enabled: true, headers_from_env: {} };
const task = (over: Record<string, unknown>) => ({
  id: "t-1", repo: "o/a", issue: 7, issue_url: "https://github.com/o/a/issues/7", state: "done", pr_url: null,
  attempts: 1, started: null, updated: new Date().toISOString(), model: "free/auto", policy: "no-train", reason: null, sources: [], ...over,
});
const TASKS = [
  task({ id: "t-1", state: "pr-open", pr_url: "https://github.com/o/a/pull/9" }),
  task({ id: "t-2", state: "failed", issue: 8, issue_url: "https://github.com/o/a/issues/8", reason: "boom", policy: "may-train" }),
  task({ id: "t-3", state: "waiting-quota", issue: null, issue_url: null, repo: "o/b", policy: "may-train", reason: null, sources: [{ kind: "waiting-quota", reason: "OpenRouter Free: cooling", until: Date.now() + 3_600_000 }] }),
  task({ id: "t-4", state: "running", repo: "o/b", issue: 9, issue_url: "https://github.com/o/b/issues/9", started: new Date(Date.now() - 52 * 60_000).toISOString() }),
  task({ id: "t-5", state: "queued", issue: null, issue_url: null }),
];
const overview = {
  generated_at: "2026-12-12T10:00:00.000Z", worker_limit: 2,
  needs_you: {
    pull_requests: [{ task_id: "t-1", repo: "o/a", title: "Fix login", pr_url: "https://github.com/o/a/pull/9", updated: "2026-12-12T10:00:00.000Z" }],
    failed: [{ task_id: "t-2", repo: "o/a", title: "Add cache", reason: "boom", attempts: 1, updated: "2026-12-12T10:00:00.000Z" }],
    chats: [],
  },
  running: [],
  week: { days: [], tasks: 0, success_rate: null, median_minutes_to_pr: null, repos: [] },
  pull_requests: { opened: 0, merged_by_sandbox: 0 },
};

function stub(tasks = TASKS): void {
  globalThis.fetch = ((input: string) => {
    const path = (String(input).replace(/^https?:\/\/[^/]+/, "").split("?")[0]) ?? "";
    if (path === "/api/sandbox/tasks") return Promise.resolve(json({ tasks }));
    if (path === "/api/sandbox/overview") return Promise.resolve(json(overview));
    if (path === "/api/sandbox/task-groups") return Promise.resolve(json({ groups: [] }));
    if (path === "/api/health/sources") return Promise.resolve(json({ items: [SOURCE] }));
    if (path === "/api/sandbox/repos") return Promise.resolve(json({ repos: [{ full_name: "o/a", privacy: "no-train" }] }));
    if (path === "/api/sandbox/split/t-1") return Promise.resolve(json({ task_id: "t-1", state: "running", plan: null, added_dependencies: [], review_required: false, token_budget: 1, tokens_used: 0, pull_request: null, note: null, children: [{ subtask: "s1", task_id: "t-5", state: "queued", attempts: 0, source: null, model: null, tokens: 0, started: null, finished: null, duration_ms: null }], sources: [] }));
    return Promise.resolve(json({ error: "not stubbed" }, 404));
  }) as unknown as typeof fetch;
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen="tasks" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}
const chip = (name: string): HTMLElement => screen.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
const rows = (): string[] => within(screen.getByRole("table", { name: "Task queue" })).getAllByRole("row").slice(1).map((row) => row.textContent ?? "");

beforeEach(() => { window.localStorage.clear(); location.hash = "#/sandbox/tasks"; stub(); });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("tabs", () => {
  test("the strip shows counts and the Needs you badge, Tasks is the default", async () => {
    mount();
    await screen.findByRole("table", { name: "Task queue" });
    const tabs = within(screen.getByRole("tablist", { name: "Task views" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Tasks5", "Live work3", "Needs you2"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]?.getAttribute("href")).toBe("#/sandbox/tasks/live");
    expect(tabs[2]?.getAttribute("data-needs")).toBe("true");
  });

  test("Live work shows one real state per card, with reason, time, source and links", async () => {
    location.hash = "#/sandbox/tasks/live";
    mount();
    const waiting = (await screen.findByText(/waiting for quota since/)).closest("article") as HTMLElement;
    expect(within(waiting).getAllByText("waiting-quota")).toHaveLength(1);
    expect(within(waiting).queryByText("queued")).toBeNull();
    expect(within(waiting).queryByText("running")).toBeNull();
    expect(waiting.textContent).toContain("OpenRouter Free: cooling");
    expect(waiting.textContent).toContain("may train");
    const running = screen.getByText(/^running 52m/).closest("article") as HTMLElement;
    expect(within(running).getByRole("link", { name: "#9" }).getAttribute("href")).toBe("https://github.com/o/b/issues/9");
    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.queryByRole("table", { name: "Task queue" })).toBeNull();
  });

  test("Needs you lists pull requests and failed tasks", async () => {
    location.hash = "#/sandbox/tasks/needs";
    mount();
    expect((await screen.findByRole("link", { name: "Fix login" })).getAttribute("href")).toBe("https://github.com/o/a/pull/9");
    expect(screen.getByText("Add cache")).toBeTruthy();
  });
});

describe("filters", () => {
  test("chips show live counts and filter; combined filters narrow further", async () => {
    mount();
    await screen.findByRole("table", { name: "Task queue" });
    expect(chip("All").textContent).toContain("5");
    expect(chip("Has PR").textContent).toContain("1");
    expect(chip("Has issue").textContent).toContain("3");
    expect(chip("Chat-created").textContent).toContain("2");
    await waitFor(() => expect(chip("Parent tasks").textContent).toContain("1"));
    expect(chip("Children").textContent).toContain("1");
    fireEvent.click(chip("Has issue"));
    expect(rows()).toHaveLength(3);
    fireEvent.click(chip("No PR"));
    expect(rows()).toHaveLength(2);
    expect(chip("Has issue").getAttribute("aria-pressed")).toBe("true");
    expect(location.hash).toBe("#/sandbox/tasks?pr=no&issue=yes");
    fireEvent.click(chip("Children"));
    expect(await screen.findByText("No task matches")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(rows()).toHaveLength(5);
    expect(location.hash).toBe("#/sandbox/tasks");
    expect(window.localStorage.getItem(FILTER_STORAGE_KEY)).toBe("");
  });

  test("the URL query sets the view and a repeat visit restores the saved filters", async () => {
    location.hash = "#/sandbox/tasks?state=failed";
    const first = mount();
    await screen.findByRole("table", { name: "Task queue" });
    expect(rows()).toHaveLength(1);
    expect(chip("Failed").getAttribute("aria-pressed")).toBe("true");
    first.unmount();
    location.hash = "#/sandbox/tasks";
    mount();
    await screen.findByRole("table", { name: "Task queue" });
    expect(rows()).toHaveLength(1);
  });

  test("repo, source and state chips in a row filter the list; the search box finds text", async () => {
    mount();
    await screen.findByRole("table", { name: "Task queue" });
    fireEvent.click(screen.getAllByRole("button", { name: "Filter by repo o/b" })[0] as HTMLElement);
    expect(rows()).toHaveLength(2);
    expect(location.hash).toBe("#/sandbox/tasks?repo=o%2Fb");
    fireEvent.click(screen.getAllByRole("button", { name: "Filter by state running" })[0] as HTMLElement);
    expect(rows()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "boom" } });
    expect(rows()).toHaveLength(1);
  });

  test("links open GitHub in a new tab and a row opens the task", async () => {
    mount();
    await screen.findByRole("table", { name: "Task queue" });
    const issue = screen.getAllByRole("link", { name: "#7" })[0] as HTMLAnchorElement;
    expect(issue.getAttribute("href")).toBe("https://github.com/o/a/issues/7");
    expect(issue.getAttribute("target")).toBe("_blank");
    expect((screen.getByRole("link", { name: "PR" }) as HTMLAnchorElement).getAttribute("href")).toBe("https://github.com/o/a/pull/9");
    expect((screen.getAllByRole("link", { name: "Open o/a on GitHub" })[0] as HTMLAnchorElement).getAttribute("href")).toBe("https://github.com/o/a");
    fireEvent.click(within(screen.getByRole("table", { name: "Task queue" })).getAllByRole("row")[1] as HTMLElement);
    await waitFor(() => expect(location.hash).toContain("task=t-1"));
  });
});

test("the badge and Needs you rows ignore stale overview items for closed tasks", async () => {
  stub([task({ id: "t-1", state: "rejected" }), task({ id: "t-2", state: "dismissed" })]);
  location.hash = "#/sandbox/tasks/needs";
  mount();
  await screen.findByText("Nothing waits for you");
  expect(screen.getByRole("tab", { name: /Needs you/ }).textContent).toBe("Needs you0");
  expect(screen.getByRole("tab", { name: /Live work/ }).textContent).toBe("Live work0");
});
