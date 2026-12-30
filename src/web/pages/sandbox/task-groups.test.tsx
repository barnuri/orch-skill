import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SandboxPage } = await import("./SandboxPage");

const realFetch = globalThis.fetch;
interface Call { readonly method: string; readonly path: string; readonly body: unknown }
let calls: Call[] = [];
let routes: Record<string, () => Response> = {};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stub(extra: Record<string, () => Response>): void {
  routes = extra;
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, "");
    const method = init?.method ?? "GET";
    const path = url.split("?")[0] ?? url;
    calls.push({ method, path: url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const route = routes[`${method} ${path}`] ?? routes[path];
    return Promise.resolve(route === undefined ? json({ error: "not stubbed" }, 404) : route());
  }) as unknown as typeof fetch;
}

const SOURCE = { id: "agent-dispatcher", name: "agent-sandbox", url: "http://c/status", timeout_ms: 5000, enabled: true, headers_from_env: {} };
const REPOS = { repos: [{ full_name: "barnuri/secret", privacy: "no-train" }, { full_name: "barnuri/open", privacy: "any" }, { full_name: "barnuri/third", privacy: "any" }] };
const child = (over: Record<string, unknown> = {}) => ({
  repo: "barnuri/secret", id: "t-1", issue: 4, issue_url: "https://github.com/barnuri/secret/issues/4", state: "running", pr_url: null,
  attempts: 1, started: null, updated: null, model: "free/private", policy: "no-train", reason: null, ...over,
});
const group = (over: Record<string, unknown> = {}) => ({
  id: "g-1", title: "Rename the flag", created: null, updated: null, state: "partial", repos: ["barnuri/secret", "barnuri/open"],
  children: [
    child({ state: "pr-open", pr_url: "https://github.com/barnuri/secret/pull/5" }),
    child({ repo: "barnuri/open", id: null, issue: null, issue_url: null, state: "failed", attempts: 0, model: null, policy: "any", reason: "issue creation failed: 404" }),
  ], ...over,
});
const loose = { id: "t-9", repo: "barnuri/third", issue: 1, issue_url: "https://github.com/barnuri/third/issues/1", state: "done", pr_url: null, attempts: 1, model: "m/x", policy: "any" };
const base = { "/api/health/sources": () => json({ items: [SOURCE] }), "/api/sandbox/repos": () => json(REPOS) };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen="tasks" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}
const posted = (suffix: string): Call | undefined => calls.find((call) => call.method === "POST" && call.path.endsWith(suffix));

beforeEach(() => { calls = []; location.hash = ""; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("New task form, multi-repo", () => {
  test("one repo posts the single shape; extra repos post repos[] without privacy", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [] }), "/api/sandbox/task-groups": () => json({ groups: [] }),
      "POST /api/sandbox/tasks": () => json({ group_id: "g-1", children: [{ repo: "barnuri/secret", id: "t-1", issue_url: null, error: null }, { repo: "barnuri/open", id: "t-2", issue_url: null, error: null }] }, 201) });
    mount();
    const form = await screen.findByRole("form", { name: "New task" });
    await waitFor(() => expect(form.textContent).toContain("only models that do not train on prompts"));
    const open = screen.getByRole("checkbox", { name: "barnuri/open" }) as HTMLInputElement;
    expect(within(form).getAllByText("may-train").length).toBe(2);
    fireEvent.change(screen.getByPlaceholderText("What should the agent do?"), { target: { value: "Rename" } });
    fireEvent.click(open);
    await waitFor(() => expect(screen.getByRole("button", { name: "Create 2 tasks" })).toBeTruthy());
    expect(form.textContent).toContain("never gets a model that may train");
    fireEvent.click(screen.getByRole("button", { name: "Create 2 tasks" }));
    await waitFor(() => expect(posted("/api/sandbox/tasks")).toBeDefined());
    expect(posted("/api/sandbox/tasks")?.body).toEqual({ repos: ["barnuri/secret", "barnuri/open"], title: "Rename", body: "sandbox-profile-role: any-profile" });
    expect(posted("/api/sandbox/tasks")?.body).not.toHaveProperty("privacy");
  });

  test("a no-train repo shows why when picked, and the picker stops at 8 repositories", async () => {
    const many = { repos: Array.from({ length: 10 }, (_, i) => ({ full_name: `o/r${i}`, privacy: i === 1 ? "no-train" : "any" })) };
    stub({ ...base, "/api/sandbox/repos": () => json(many), "/api/sandbox/tasks": () => json({ tasks: [] }), "/api/sandbox/task-groups": () => json({ groups: [] }) });
    mount();
    const form = await screen.findByRole("form", { name: "New task" });
    await screen.findByRole("checkbox", { name: "o/r1" });
    fireEvent.click(screen.getByRole("checkbox", { name: "o/r1" }));
    expect(form.textContent).toContain("Private repository");
    for (let i = 2; i < 8; i++) fireEvent.click(screen.getByRole("checkbox", { name: `o/r${i}` }));
    expect(form.textContent).toContain("8 of 8");
    expect((screen.getByRole("checkbox", { name: "o/r8" }) as HTMLInputElement).disabled).toBe(true);
  });
});

describe("Queue group row", () => {
  test("shows the derived state, per-repo badges with PR links, and hides children from loose rows", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [task("t-1"), loose] }), "/api/sandbox/task-groups": () => json({ groups: [group()] }) });
    mount();
    const row = await screen.findByRole("region", { name: "Group Rename the flag" });
    expect(row.textContent).toContain("partial");
    const badges = within(row).getByRole("list", { name: "Repositories" });
    expect(badges.textContent).toContain("secret · pr-open");
    expect(badges.textContent).toContain("open · failed");
    expect((within(row).getByRole("link", { name: "PR of barnuri/secret" }) as HTMLAnchorElement).href).toBe("https://github.com/barnuri/secret/pull/5");
    const table = screen.getByRole("table", { name: "Task queue" });
    expect(table.textContent).toContain("barnuri/third");
    expect(within(table).queryByRole("button", { name: "Open task t-1" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open task t-9" })).toBeTruthy();
  });

  test("expands to child rows with reason and per-child Retry that asks first", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [] }), "/api/sandbox/task-groups": () => json({ groups: [group()] }), "POST /api/sandbox/task-groups/g-1/retry": () => json(group()) });
    mount();
    const toggle = await screen.findByRole("button", { name: "Rename the flag", expanded: false });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const children = screen.getByRole("list", { name: "Group tasks" });
    expect(children.textContent).toContain("issue creation failed: 404");
    expect(children.textContent).toContain("free/private".split("/")[1] ?? "");
    fireEvent.click(screen.getByRole("button", { name: "Retry barnuri/open" }));
    expect(posted("/retry")).toBeUndefined();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posted("/api/sandbox/task-groups/g-1/retry")?.body).toEqual({ repo: "barnuri/open" }));
  });

  test("whole-group Cancel confirms and posts with no repo; Retry all appears only when something failed", async () => {
    const running = group({ state: "running", children: [child(), child({ repo: "barnuri/open", id: "t-2", state: "queued" })] });
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [] }), "/api/sandbox/task-groups": () => json({ groups: [running] }), "POST /api/sandbox/task-groups/g-1/cancel": () => json(running) });
    mount();
    await screen.findByRole("region", { name: "Group Rename the flag" });
    expect(screen.queryByRole("button", { name: /Retry group/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel group Rename the flag" }));
    expect(posted("/cancel")).toBeUndefined();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel group" }));
    await waitFor(() => expect(posted("/api/sandbox/task-groups/g-1/cancel")?.body).toEqual({}));
  });

  test("a done group has no actions", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [] }), "/api/sandbox/task-groups": () => json({ groups: [group({ state: "done", children: [child({ state: "done" })] })] }) });
    mount();
    const row = await screen.findByRole("region", { name: "Group Rename the flag" });
    expect(within(row).queryByRole("button", { name: /Retry|Cancel/ })).toBeNull();
  });
});

function task(id: string) {
  return { id, repo: "barnuri/secret", issue: 4, issue_url: null, state: "running", pr_url: null, attempts: 1, model: "free/private", policy: "no-train" };
}

test("dismissed children have Undo instead of Retry even on legacy group responses", async () => {
  const old = child({ state: "failed" });
  const newer = child({ id: "t-2", repo: "barnuri/open", state: "dismissed" });
  stub({ ...base,
    "/api/sandbox/tasks": () => json({ tasks: [{ ...old, dismissed: { by: "owner", at: "today" } }, newer] }),
    "/api/sandbox/task-groups": () => json({ groups: [group({ children: [old, newer] })] }),
  });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Rename the flag", expanded: false }));
  expect(screen.getByText("closed")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /Undo dismiss of task/ })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
});
