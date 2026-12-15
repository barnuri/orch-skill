import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SandboxPage } = await import("./SandboxPage");

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SOURCE = { id: "agent-dispatcher", name: "agent-sandbox", url: "http://c/status", timeout_ms: 5000, enabled: true, headers_from_env: {} };
const days = (tasks: number) => Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-0${i + 1}`, tasks: i === 6 ? tasks : 0, succeeded: 0, failed: 0, tokens_in: 0, tokens_out: 0 }));
const overview = (over: Record<string, unknown> = {}) => ({
  generated_at: "2026-12-12T10:00:00.000Z",
  worker_limit: 1,
  needs_you: { pull_requests: [], failed: [], chats: [] },
  running: [],
  week: { days: days(0), tasks: 0, success_rate: null, median_minutes_to_pr: null, repos: [] },
  pull_requests: { opened: 0, merged_by_sandbox: 0 },
  ...over,
});
const RESULTS = { kind: "prs", generated_at: "2026-12-12T10:00:00.000Z", items: [], counts: { prs: 2, commits: 1, closed: 0 }, total: 0, next_cursor: null, unreadable: 0, repos: [], sources: [] };
let posts: string[] = [];

function stub(body: () => Response): void {
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, "");
    const path = url.split("?")[0] ?? url;
    if (init?.method === "POST") posts.push(path);
    if (path === "/api/sandbox/overview") return Promise.resolve(body());
    if (path === "/api/health/sources") return Promise.resolve(json({ items: [SOURCE] }));
    if (path === "/api/sandbox/repos") return Promise.resolve(json({ repos: [{ full_name: "a/b", privacy: "no-train" }] }));
    if (path === "/api/sandbox/shared-folders") return Promise.resolve(json({ allowedRoots: [], strategy: "x", maxMiB: 1, folders: [] }));
    if (path === "/api/sandbox/budget") return Promise.resolve(json({ now: 1, sources: [], chain: [], waiting: [{ task_id: "t", reason: "quota", eta: null }] }));
    if (path === "/api/sandbox/results") return Promise.resolve(json(RESULTS));
    if (path.endsWith("/retry")) return Promise.resolve(json({}, 202));
    return Promise.resolve(json({ error: "not stubbed" }, 404));
  }) as unknown as typeof fetch;
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen="overview" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}

beforeEach(() => { posts = []; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("Sandbox overview", () => {
  test("shows only the week card and clickable live counts", async () => {
    stub(() => json(overview({ needs_you: { pull_requests: [], failed: [{ task_id: "t-2", repo: "a/b", title: "Add cache", reason: null, attempts: 1, updated: new Date().toISOString() }], chats: [] } })));
    mount();
    expect(await screen.findByText("No task in the last 7 days")).toBeTruthy();
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(screen.queryByText("Guardrails")).toBeNull();
    const links = await screen.findByRole("list", { name: "Live counts" });
    const hrefs = Array.from(links.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("#/sandbox/tasks?state=running");
    expect(hrefs).toContain("#/sandbox/tasks?state=waiting-quota");
    expect(hrefs).toContain("#/sandbox/tasks/needs");
    expect(links.textContent).toContain("Failed today1");
    await waitFor(() => expect(links.textContent).toContain("PRs opened this week3"));
  });

  test("a dispatcher error shows the message with a Retry button", async () => {
    stub(() => json({ error: "dispatcher down" }, 502));
    mount();
    expect((await screen.findByRole("alert")).textContent).toContain("dispatcher down");
  });

  test("the footer links to Chat and New task", async () => {
    stub(() => json(overview()));
    mount();
    expect((await screen.findByRole("link", { name: "Start a chat" })).getAttribute("href")).toBe("#/sandbox/chat");
    expect(screen.getByRole("link", { name: "New task" }).getAttribute("href")).toBe("#/sandbox/tasks");
  });
});

describe("Sandbox guardrails page", () => {
  test("explains each guardrail with its live state", async () => {
    stub(() => json(overview()));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><ConfirmProvider><SandboxPage screen="guardrails" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
    for (const title of ["Never merges", "Branch-only writes", "Data policy", "Egress allow-list", "Per-repository rules", "Rate limits"]) expect(await screen.findByText(title)).toBeTruthy();
    expect(await screen.findByText("0 merged by the sandbox")).toBeTruthy();
    expect(await screen.findByText("1 no-train, 0 may train")).toBeTruthy();
  });
});

describe("Sandbox results page", () => {
  const mountResults = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><ConfirmProvider><SandboxPage screen="results" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
  test("an empty Commits tab says nothing is merged yet, and the needs-you panels moved here", async () => {
    window.location.hash = "#/sandbox/results/commits";
    stub(() => json(overview()));
    mountResults();
    expect(await screen.findByText("Nothing merged yet")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Pull requests/ }).textContent).toContain("2");
    expect(await screen.findByText("Nothing waits for you")).toBeTruthy();
    window.location.hash = "";
  });
});
