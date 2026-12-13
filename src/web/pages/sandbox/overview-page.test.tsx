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
  test("an empty install shows empty states and the 0 merged guardrail", async () => {
    stub(() => json(overview()));
    mount();
    expect(await screen.findByText("Nothing waits for you")).toBeTruthy();
    expect(screen.getByText("No task is running")).toBeTruthy();
    expect(screen.getByText("No task in the last 7 days")).toBeTruthy();
    expect(screen.getByText("The sandbox never merges. You review and merge every pull request.")).toBeTruthy();
  });

  test("needs-you items link out and a failed task retries", async () => {
    stub(() => json(overview({
      needs_you: {
        pull_requests: [{ task_id: "t-1", repo: "a/b", title: "Fix login", pr_url: "https://github.com/a/b/pull/3", updated: "2026-12-12T10:00:00.000Z" }],
        failed: [{ task_id: "t-2", repo: "a/b", title: "Add cache", reason: "tests failed", attempts: 2, updated: "2026-12-12T10:00:00.000Z" }],
        chats: [],
      },
      running: [{ task_id: "t-3", title: "Run lint", state: "running", started: "2026-12-12T09:00:00.000Z", model: "free/private", policy: "no-train", repos: [{ repo: "a/b", state: "running", pr_url: null }] }],
    })));
    mount();
    expect((await screen.findByRole("link", { name: "Fix login" })).getAttribute("href")).toBe("https://github.com/a/b/pull/3");
    expect(screen.getByText("tests failed")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Follow the live events" }).getAttribute("href")).toBe("#/sandbox/tasks?task=t-3");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts).toContain("/api/sandbox/tasks/t-2/retry"));
  });

  test("a dispatcher error shows the message with a Retry button", async () => {
    stub(() => json({ error: "dispatcher down" }, 502));
    mount();
    expect((await screen.findByRole("alert")).textContent).toContain("dispatcher down");
  });

  test("the Start a chat box opens the chat with the question", async () => {
    stub(() => json(overview()));
    mount();
    const input = await screen.findByLabelText("Start a chat");
    fireEvent.change(input, { target: { value: "what changed?" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(location.hash).toBe("#/sandbox/chat?q=what%20changed%3F");
  });
});
