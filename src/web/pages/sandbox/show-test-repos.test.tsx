import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SandboxPage } = await import("./SandboxPage");
const { isTestItem, readShowTest, SHOW_TEST_KEY } = await import("./show-test-repos");

const realFetch = globalThis.fetch;
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const SOURCE = { id: "agent-dispatcher", name: "agent-sandbox", url: "http://c/status", timeout_ms: 5000, enabled: true, headers_from_env: {} };
const task = (id: string, repo: string, isTest: boolean) => ({ id, repo, issue: 1, state: "queued", attempts: 0, isTest });
let overviewUrls: string[] = [];

function stub(): void {
  globalThis.fetch = ((input: string) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, "");
    const path = url.split("?")[0] ?? url;
    if (path === "/api/sandbox/tasks") return Promise.resolve(json({ tasks: [task("a", "barnuri/app", false), task("b", "barnuri/agent-sandbox-scratch-1", true), task("c", "barnuri/agent-sandbox-scratch-2", true)] }));
    if (path === "/api/sandbox/overview") {
      overviewUrls.push(url);
      return Promise.resolve(json({ generated_at: "2026-12-12T10:00:00.000Z", worker_limit: 1, needs_you: { pull_requests: [], failed: [], chats: [] }, running: [], week: { days: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-0${i + 1}`, tasks: 0, succeeded: 0, failed: 0, tokens_in: 0, tokens_out: 0 })), tasks: 0, success_rate: null, median_minutes_to_pr: null, repos: [] }, hidden: { test_repo_pull_requests: 0, test_repo_failed: 0, test_repo_tasks: 4 }, pull_requests: { opened: 0, merged_by_sandbox: 0 } }));
    }
    if (path === "/api/health/sources") return Promise.resolve(json({ items: [SOURCE] }));
    if (path === "/api/sandbox/repos") return Promise.resolve(json({ repos: [{ full_name: "barnuri/app", privacy: "any" }] }));
    if (path === "/api/sandbox/task-groups") return Promise.resolve(json({ groups: [] }));
    if (path === "/api/sandbox/results") return Promise.resolve(json({ kind: "prs", generated_at: "x", items: [], counts: { prs: 0, commits: 0, closed: 0 }, total: 0, next_cursor: null, unreadable: 0, hidden_test: 3, repos: [], sources: [] }));
    return Promise.resolve(json({}));
  }) as unknown as typeof fetch;
}

function mount(screenName: "tasks" | "overview") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen={screenName} /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}

beforeEach(() => { overviewUrls = []; location.hash = ""; window.localStorage.clear(); stub(); });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("show test repos state", () => {
  const memory = (initial?: string) => {
    const map = new Map<string, string>(initial === undefined ? [] : [[SHOW_TEST_KEY, initial]]);
    return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
  };
  test("off by default, saved value wins, ?test=1 turns on and persists, ?test=0 turns off", () => {
    expect(readShowTest(memory(), "", "")).toBe(false);
    expect(readShowTest(memory("1"), "", "")).toBe(true);
    const store = memory();
    expect(readShowTest(store, "?test=1", "")).toBe(true);
    expect(readShowTest(store, "", "")).toBe(true);
    expect(readShowTest(store, "", "#/sandbox/tasks?test=0")).toBe(false);
    expect(readShowTest(store, "", "")).toBe(false);
  });
  test("isTest wins over the older test_repo flag", () => {
    expect(isTestItem({ isTest: false, test_repo: true })).toBe(false);
    expect(isTestItem({ test_repo: true })).toBe(true);
    expect(isTestItem({})).toBe(false);
  });
});

describe("Tasks page toggle", () => {
  test("test repos are hidden with an N hidden hint, the toggle shows them and persists", async () => {
    mount("tasks");
    expect(await screen.findByText("2 hidden")).toBeTruthy();
    await waitFor(() => expect(document.body.textContent).toContain("1 of 1 tasks"));
    expect(document.body.textContent).not.toContain("scratch-1");
    fireEvent.click(screen.getByRole("checkbox", { name: /Show test repos/ }));
    await waitFor(() => expect(document.body.textContent).toContain("3 of 3 tasks"));
    expect(screen.queryByText("2 hidden")).toBeNull();
    expect(window.localStorage.getItem(SHOW_TEST_KEY)).toBe("1");
  });
});

describe("Overview toggle", () => {
  test("the overview request follows the toggle and shows the hidden count", async () => {
    mount("overview");
    expect(await screen.findByText("4 hidden")).toBeTruthy();
    expect(overviewUrls.every((url) => !url.includes("test=1"))).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Show test repos/ }));
    await waitFor(() => expect(overviewUrls.some((url) => url.includes("test=1"))).toBe(true));
  });
});
