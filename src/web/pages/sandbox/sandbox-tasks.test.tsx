import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { canonicalSandboxHash, parseRoute } = await import("../../router/route");
const { parseSse } = await import("./sse");
const { SandboxPage } = await import("./SandboxPage");

const realFetch = globalThis.fetch;
interface Call { readonly method: string; readonly path: string; readonly body: unknown }
let calls: Call[] = [];
let routes: Record<string, () => Response> = {};

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sse = (text: string): Response => new Response(text, { headers: { "content-type": "text/event-stream" } });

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
const REPOS = { repos: [{ full_name: "barnuri/secret", privacy: "no-train" }, { full_name: "barnuri/open", privacy: "any" }] };
const task = (over: Record<string, unknown> = {}) => ({
  id: "t-1", repo: "barnuri/secret", issue: 7, issue_url: "https://github.com/barnuri/secret/issues/7", state: "running",
  pr_url: "https://github.com/barnuri/secret/pull/9", attempts: 2, started: null, updated: null, model: "free/private", policy: "no-train", ...over,
});
const base = {
  "/api/health/sources": () => json({ items: [SOURCE] }),
  "/api/sandbox/repos": () => json(REPOS),
};

function mount(screenName: "tasks" | "chat" | "setup") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen={screenName} /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}
const posted = (suffix: string): Call | undefined => calls.find((call) => call.method === "POST" && call.path.endsWith(suffix));

beforeEach(() => { calls = []; location.hash = ""; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("routes and hidden state", () => {
  test("tasks and chat are sandbox screens and the legacy setup path maps to them", () => {
    expect(parseRoute("#/sandbox/tasks")).toEqual({ kind: "sandbox", screen: "tasks" });
    expect(parseRoute("#/sandbox/chat")).toEqual({ kind: "sandbox", screen: "chat" });
    expect(canonicalSandboxHash("#/setup/tasks")).toBe("#/sandbox/tasks");
  });

  test("without a registered dispatcher, Tasks and Chat redirect to the sandbox setup", async () => {
    for (const name of ["tasks", "chat"] as const) {
      location.hash = `#/sandbox/${name}`;
      stub({ "/api/health/sources": () => json({ items: [] }) });
      const view = mount(name);
      await waitFor(() => expect(location.hash).toBe("#/sandbox/setup"));
      expect(screen.queryByText("New task")).toBeNull();
      view.unmount();
    }
  });

  test("legacy sandbox URLs land on the right page", () => {
    expect(parseRoute("#/sandbox")).toEqual({ kind: "sandbox", screen: "overview" });
    expect(parseRoute("#/sandbox/tasks?task=t-1")).toEqual({ kind: "sandbox", screen: "tasks" });
    expect(canonicalSandboxHash("#/sandbox/overview")).toBeNull();
    for (const old of ["cluster", "models", "harnesses", "accounts", "github", "repos", "review"]) expect(canonicalSandboxHash(`#/sandbox/${old}`)).toBe("#/sandbox/setup");
  });

  test("the setup page shows the real cards and no demo data", async () => {
    stub({ ...base, "/api/health/dashboard": () => json({}) });
    mount("setup");
    await screen.findByText("Dispatcher");
    expect(screen.getByText("Shared folders")).toBeTruthy();
    expect(screen.queryByText("Demo data")).toBeNull();
  });
});

describe("parseSse", () => {
  test("splits events, keeps the unfinished rest and reads json fields", () => {
    const parsed = parseSse('event: state\ndata: {"state":"running"}\n\nevent: log\ndata: {"line":"clon');
    expect(parsed.events).toEqual([{ kind: "state", text: "running" }]);
    expect(parsed.rest).toContain("clon");
    expect(parseSse("data: plain\n\n").events).toEqual([{ kind: "message", text: "plain" }]);
  });
});

describe("Tasks page", () => {
  test("shows a loader, then the empty state", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [] }) });
    mount("tasks");
    expect(await screen.findByText("No tasks yet")).toBeTruthy();
  });

  test("shows an error with retry", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ error: "dispatcher down" }, 502) });
    mount("tasks");
    expect((await screen.findByRole("alert")).textContent).toContain("dispatcher down");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  test("lists the queue with state, links, attempts, model and policy", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [task(), task({ id: "t-2", state: "failed", pr_url: null, policy: "may-train" })] }) });
    mount("tasks");
    const table = await screen.findByRole("table", { name: "Task queue" });
    expect(table.textContent).toContain("running");
    expect(table.textContent).toContain("failed");
    expect(table.textContent).toContain("barnuri/secret");
    expect(table.textContent).toContain("may-train");
    const issue = screen.getAllByRole("link", { name: "#7" })[0] as HTMLAnchorElement;
    expect(issue.getAttribute("href")).toBe("https://github.com/barnuri/secret/issues/7");
    expect(issue.getAttribute("rel")).toContain("noopener");
  });

  test("the form defaults a private repo to no-train with the reason, and creates the task", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [] }), "POST /api/sandbox/tasks": () => json({ id: "t-9", issue_url: "https://github.com/x/y/issues/1" }, 201), "/api/sandbox/tasks/t-9": () => json(task({ id: "t-9" })), "/api/sandbox/tasks/t-9/events": () => sse("") });
    mount("tasks");
    const form = await screen.findByRole("form", { name: "New task" });
    await waitFor(() => expect(form.textContent).toContain("only models that do not train on prompts"));
    expect(screen.queryByRole("radio", { name: "Any model" })).toBeNull();
    const submit = screen.getByRole("button", { name: "Create task" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("What should the agent do?"), { target: { value: "Fix the flaky test" } });
    fireEvent.change(screen.getByPlaceholderText("Context, files, acceptance checks"), { target: { value: "see CI" } });
    fireEvent.click(submit);
    await waitFor(() => expect(posted("/api/sandbox/tasks")).toBeDefined());
    expect(posted("/api/sandbox/tasks")?.body).toEqual({ repo: "barnuri/secret", title: "Fix the flaky test", body: "see CI", privacy: "no-train" });
    expect(await screen.findByText(/Task created for barnuri\/secret/)).toBeTruthy();
  });

  test("the allow-list only offers selected repositories", async () => {
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [] }) });
    mount("tasks");
    await screen.findByRole("form", { name: "New task" });
    fireEvent.click(await screen.findByRole("button", { name: "Repository" }));
    expect(screen.getByRole("option", { name: "barnuri/open" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "barnuri/off" })).toBeNull();
  });

  test("row detail streams events and log lines, retries, cancels and continues", async () => {
    stub({
      ...base,
      "/api/sandbox/tasks": () => json({ tasks: [task()] }),
      "/api/sandbox/tasks/t-1": () => json(task()),
      "/api/sandbox/tasks/t-1/events": () => sse('event: state\ndata: {"state":"running"}\n\nevent: log\ndata: {"line":"cloning repo"}\n\n'),
      "POST /api/sandbox/tasks/t-1/cancel": () => json({ ok: true }, 202),
      "POST /api/sandbox/tasks/t-1/messages": () => json({ ok: true }, 202),
    });
    mount("tasks");
    fireEvent.click(await screen.findByRole("button", { name: "Open task t-1" }));
    expect((await screen.findByLabelText("Worker log")).textContent).toContain("cloning repo");
    expect(screen.getByRole("list", { name: "Task events" }).textContent).toContain("running");
    expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(posted("/api/sandbox/tasks/t-1/cancel")).toBeDefined());
    fireEvent.change(screen.getByPlaceholderText(/Tell the agent what to change/), { target: { value: "also add tests" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(posted("/api/sandbox/tasks/t-1/messages")?.body).toEqual({ text: "also add tests" }));
  });

  test("a failed row shows its reason and an inline Retry that asks first", async () => {
    location.hash = "#/sandbox/tasks";
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [task({ state: "failed", reason: "kubectl exited with 1", model: "provider/long-model-name" })] }), "POST /api/sandbox/tasks/t-1/retry": () => json({ state: "queued" }) });
    mount("tasks");
    await screen.findByText("kubectl exited with 1");
    expect(screen.getByText("long-model-name").getAttribute("title")).toBe("provider/long-model-name");
    fireEvent.click(screen.getByRole("button", { name: "Retry task t-1" }));
    expect(posted("/retry")).toBeUndefined();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posted("/t-1/retry")).toBeDefined());
  });

  test("a running row has an inline Cancel and no Retry", async () => {
    location.hash = "#/sandbox/tasks";
    stub({ ...base, "/api/sandbox/tasks": () => json({ tasks: [task()] }) });
    mount("tasks");
    await screen.findByRole("button", { name: "Cancel task t-1" });
    expect(screen.queryByRole("button", { name: "Retry task t-1" })).toBeNull();
  });

  test("Retry is enabled for a failed task", async () => {
    stub({
      ...base, "/api/sandbox/tasks": () => json({ tasks: [task({ state: "failed" })] }), "/api/sandbox/tasks/t-1": () => json(task({ state: "failed" })),
      "/api/sandbox/tasks/t-1/events": () => sse(""), "POST /api/sandbox/tasks/t-1/retry": () => json({ ok: true }, 202),
    });
    mount("tasks");
    fireEvent.click(await screen.findByRole("button", { name: "Open task t-1" }));
    const retry = (await screen.findByRole("button", { name: "Retry" })) as HTMLButtonElement;
    await waitFor(() => expect(retry.disabled).toBe(false));
    fireEvent.click(retry);
    await waitFor(() => expect(posted("/api/sandbox/tasks/t-1/retry")).toBeDefined());
  });
});

describe("Chat page", () => {
  test("shows the read-only badge and the data-policy tag", async () => {
    stub(base);
    mount("chat");
    expect(await screen.findByText("read-only")).toBeTruthy();
    expect(await screen.findByText("no-train")).toBeTruthy();
    expect(screen.getByText("Ask about this repository")).toBeTruthy();
  });

  test("streams the answer and creates a task from the chat", async () => {
    stub({
      ...base,
      "POST /api/sandbox/chat": () => new Response('event: chat\ndata: {"chat_id":"c-7"}\n\nevent: delta\ndata: {"text":"One package."}\n\nevent: done\ndata: {"chat_id":"c-7"}\n\n', { headers: { "content-type": "text/event-stream" } }),
      "POST /api/sandbox/chat/c-7/task": () => json({ id: "t-3", issue_url: null }, 201),
    });
    mount("chat");
    const box = await screen.findByLabelText("Message");
    fireEvent.change(box, { target: { value: "How is it laid out?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByLabelText("Chat messages").textContent).toContain("One package."));
    const chat = posted("/api/sandbox/chat");
    const body = (chat as { body: { repo: string; messages: unknown[] } }).body;
    expect(body.repo).toBe("barnuri/secret");
    expect(body.messages).toEqual([{ role: "user", content: "How is it laid out?" }]);
    const create = screen.getByRole("button", { name: "Create task from this chat" }) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(posted("/api/sandbox/chat/c-7/task")).toBeDefined());
    await waitFor(() => expect(location.hash).toBe("#/sandbox/tasks"));
  });

  test("a failed chat shows the error", async () => {
    stub({ ...base, "POST /api/sandbox/chat": () => json({ error: "chat worker unavailable" }, 502) });
    mount("chat");
    fireEvent.change(await screen.findByLabelText("Message"), { target: { value: "hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("chat worker unavailable");
  });

  test("no allowed repositories shows the empty state", async () => {
    stub({ ...base, "/api/sandbox/repos": () => json({ repos: [] }) });
    mount("chat");
    expect(await screen.findByText("No repositories allowed yet")).toBeTruthy();
  });
});
