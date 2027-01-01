import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SandboxPage } = await import("./SandboxPage");
const { parseRoute, SANDBOX_LINKS } = await import("../../router/route");
const { rowHash } = await import("./waiting-view");
const { WAITING_REFRESH_MS } = await import("./use-waiting");

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SOURCE = { id: "agent-dispatcher", name: "agent-sandbox", url: "http://c/status", timeout_ms: 5000, enabled: true, headers_from_env: {} };
const T1 = "11111111-1111-4111-8111-111111111111";
const action = (kind: string, label: string, endpoint: string | null = null) => ({ kind, label, endpoint });
const base = { repo: "a/b", detail: null, task_id: null, secondary: null, checks: null, auto_merge: null, eta: null, informational: false };
const row = (over: Record<string, unknown>) => ({ ...base, ...over });
const ROWS = [
  row({ id: "pr:1", kind: "pull_request", title: "Add cache", updated: "2026-12-16T10:05:00.000Z", task_id: T1, link: { kind: "pr", ref: T1, url: "https://github.com/a/b/pull/3" }, action: action("open", "Open PR"), secondary: action("guardrails", "Allow auto-merge"), checks: "pending", auto_merge: { allowed: false, reason: "no rule" } }),
  row({ id: "failed:2", kind: "failed", title: "Broken task", updated: "2026-12-16T10:04:00.000Z", task_id: "t-2", detail: "tests failed", link: { kind: "task", ref: "t-2", url: null }, action: action("retry", "Retry", "/tasks/t-2/retry"), secondary: action("info", "Cancel", "/tasks/t-2/cancel") }),
  row({ id: "plan:3", kind: "input", title: "Plan waits for approval", updated: "2026-12-16T10:03:00.000Z", task_id: "t-3", detail: "Split in 3", link: { kind: "task", ref: "t-3", url: null }, action: action("approve", "Approve plan", "/split/t-3/approve") }),
  row({ id: "credential:login:jules", kind: "credential", title: "Google Jules", repo: null, updated: "2026-12-16T10:02:00.000Z", detail: "Needs your login (opt-in).", link: { kind: "setup", ref: "logins", url: null }, action: action("setup", "Open Setup card") }),
  row({ id: "override:4", kind: "policy", title: "Override", updated: "2026-12-16T10:01:00.000Z", task_id: "t-4", link: { kind: "guardrails", ref: "a/b", url: null }, action: action("guardrails", "Review policy") }),
  row({ id: "quota:5", kind: "quota", title: "Quota wait", updated: "2026-12-16T10:00:00.000Z", task_id: "t-5", detail: "all sources cooling", eta: "2026-12-16T12:00:00.000Z", informational: true, link: { kind: "task", ref: "t-5", url: null }, action: action("info", "Resumes by itself") }),
];
const waiting = (rows: unknown[], hidden = 0) => ({
  generated_at: "2026-12-16T10:06:00.000Z", count: rows.filter((r) => !(r as { informational: boolean }).informational).length,
  counts: { pull_request: 1, failed: 1, input: 1, credential: 1, policy: 1, quota: 0 }, rows, hidden: { test_repo_items: hidden },
});
let posts: string[] = [];
let queries: string[] = [];

function stub(body: () => Response): void {
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, "");
    const path = url.split("?")[0] ?? url;
    if (path === "/api/sandbox/waiting") queries.push(url);
    if (init?.method === "POST") posts.push(`${path} ${String(init.body ?? "")}`);
    if (path === "/api/sandbox/waiting") return Promise.resolve(body());
    if (path === "/api/health/sources") return Promise.resolve(json({ items: [SOURCE] }));
    if (path === "/api/sandbox/waiting/not-wanted") return Promise.resolve(json({ id: "x", not_wanted: String(init?.body).includes("true") }));
    if (path === "/api/sandbox/waiting/not-wanted/bulk") return Promise.resolve(json(JSON.parse(String(init?.body))));
    if (init?.method === "POST") return Promise.resolve(json({}, 202));
    return Promise.resolve(json({ error: "not stubbed" }, 404));
  }) as unknown as typeof fetch;
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen="waiting" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}

beforeEach(() => { posts = []; queries = []; window.localStorage.clear(); });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("route and menu", () => {
  test("#/sandbox/waiting is a Sandbox screen next to Overview", () => {
    expect(parseRoute("#/sandbox/waiting")).toEqual({ kind: "sandbox", screen: "waiting" });
    const labels = SANDBOX_LINKS.map((link) => link.screen);
    expect(labels.slice(0, 3)).toEqual(["overview", "waiting", "tasks"]);
  });
  test("a row opens its deep link", () => {
    expect(rowHash(ROWS[1] as never)).toBe("#/sandbox/tasks?task=t-2");
    expect(rowHash(ROWS[3] as never)).toBe("#/sandbox/setup/models/logins");
    expect(rowHash(ROWS[4] as never)).toBe("#/sandbox/guardrails");
  });
  test("the list refreshes every 15 s", () => expect(WAITING_REFRESH_MS).toBe(15_000));
});

describe("Waiting for you page", () => {
  test("lists every kind with its primary action, in the server order", async () => {
    stub(() => json(waiting(ROWS)));
    mount();
    const list = await screen.findByRole("list", { name: "Waiting for you" });
    const items = Array.from(list.querySelectorAll("li.wf-row"));
    expect(items.map((li) => li.getAttribute("data-kind"))).toEqual(["pull_request", "failed", "input", "credential", "policy", "quota"]);
    expect(screen.getByTestId("waiting-total").textContent).toBe("5 waiting");
    expect(screen.getByText("Open PR").getAttribute("href")).toBe("https://github.com/a/b/pull/3");
    expect(screen.getByText("Checks running")).toBeTruthy();
    expect(screen.getByText("Auto-merge off")).toBeTruthy();
    expect(screen.getByText("Open Setup card").getAttribute("href")).toBe("#/sandbox/setup/models/logins");
    expect(screen.getByText("Review policy").getAttribute("href")).toBe("#/sandbox/guardrails");
    expect(screen.getByText("Open log").getAttribute("href")).toBe("#/sandbox/tasks?task=t-2");
    expect(screen.getByText("tests failed")).toBeTruthy();
    expect(list.textContent).not.toMatch(/sk-|api[_ ]key value/i);
  });

  test("Retry, Cancel and Approve post to the dispatcher", async () => {
    stub(() => json(waiting(ROWS)));
    mount();
    fireEvent.click(await screen.findByText("Retry"));
    await waitFor(() => expect(posts.some((p) => p.startsWith("/api/sandbox/tasks/t-2/retry"))).toBe(true));
    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() => expect(posts.some((p) => p.startsWith("/api/sandbox/tasks/t-2/cancel"))).toBe(true));
    fireEvent.click(screen.getByText("Approve plan"));
    await waitFor(() => expect(posts.some((p) => p.startsWith("/api/sandbox/split/t-3/approve"))).toBe(true));
  });

  test("Not wanted on a credential row posts and Undo reverses; the toggle asks for flagged rows", async () => {
    stub(() => json(waiting(ROWS)));
    mount();
    await screen.findByText("Google Jules");
    fireEvent.click([...document.querySelectorAll('li[data-kind="credential"] button')].find((b) => b.textContent === "Not wanted")!);
    await waitFor(() => expect(posts.some((p) => p === '/api/sandbox/waiting/not-wanted {"id":"credential:login:jules","not_wanted":true}')).toBe(true));
    fireEvent.click(await screen.findByText("Undo"));
    await waitFor(() => expect(posts.some((p) => p.endsWith('"not_wanted":false}'))).toBe(true));
  });

  test("a not-wanted row shows a chip and Undo when the toggle is on", async () => {
    window.localStorage.setItem("sandbox.showNotWanted", "1");
    const flagged = row({ id: "credential:login:cline", kind: "credential", title: "Cline", repo: null, updated: "2026-12-16T09:00:00.000Z", not_wanted: true, link: { kind: "setup", ref: "logins", url: null }, action: action("setup", "Open Setup card") });
    stub(() => json(waiting([...ROWS, flagged])));
    mount();
    await screen.findByText("Cline");
    expect(queries.some((q) => q.includes("not_wanted=1"))).toBe(true);
    expect(screen.getAllByText("Not wanted").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Undo").length).toBe(1);
  });

  test("Dismiss all marks every dismissible row in one call, and Undo all restores the batch", async () => {
    stub(() => json(waiting(ROWS)));
    mount();
    await screen.findByText("Google Jules");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss all waiting items" }));
    const ids = '["pr:1","failed:2","plan:3","credential:login:jules"]';
    await waitFor(() => expect(posts).toContain(`/api/sandbox/waiting/not-wanted/bulk {"ids":${ids},"not_wanted":true}`));
    fireEvent.click(await screen.findByRole("button", { name: "Undo dismiss all waiting items" }));
    await waitFor(() => expect(posts).toContain(`/api/sandbox/waiting/not-wanted/bulk {"ids":${ids},"not_wanted":false}`));
  });

  test("the answer box sends the text to the task", async () => {
    stub(() => json(waiting(ROWS)));
    mount();
    const box = await screen.findByLabelText("Your answer");
    fireEvent.change(box, { target: { value: "use sqlite" } });
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(posts.some((p) => p.startsWith("/api/sandbox/tasks/t-3/messages") && p.includes("use sqlite"))).toBe(true));
  });

  test("an empty list shows Nothing waits for you", async () => {
    stub(() => json(waiting([])));
    mount();
    expect(await screen.findByText("Nothing waits for you")).toBeTruthy();
  });

  test("hidden test repo items show a count, and the toggle asks for them", async () => {
    stub(() => json(waiting(ROWS, 4)));
    mount();
    expect(await screen.findByText("4 hidden")).toBeTruthy();
    expect(queries[0]).not.toContain("test=1");
    fireEvent.click(screen.getByLabelText(/Show test repos/));
    await waitFor(() => expect(queries.some((q) => q.includes("test=1"))).toBe(true));
  });

  test("a dispatcher error shows the message and Retry", async () => {
    stub(() => json({ error: "dispatcher down" }, 502));
    mount();
    expect((await screen.findByRole("alert")).textContent).toContain("dispatcher down");
  });
});
