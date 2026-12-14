import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(30_000);
import { installDom } from "../../test/dom";

installDom();
Object.defineProperty(globalThis, "sessionStorage", { value: (globalThis as unknown as { window: Window }).window.sessionStorage, configurable: true });
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const layoutHeight = (el: HTMLElement): number => (el.getAttribute("data-testid") === "thread-scroll" ? 600 : el.classList.contains("thread-item") ? 88 : 0);
const LAYOUT_PROPS = ["clientHeight", "offsetHeight", "clientWidth", "offsetWidth"] as const;
const realLayout = LAYOUT_PROPS.map((key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const);
for (const key of LAYOUT_PROPS) {
  Object.defineProperty(proto, key, { configurable: true, get(this: HTMLElement) { return key.endsWith("Width") ? 800 : layoutHeight(this); } });
}
const { cleanup, configure, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
configure({ asyncUtilTimeout: 10_000 });
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SandboxPage } = await import("./SandboxPage");
const { newChatId } = await import("./ChatPage");

const realFetch = globalThis.fetch;
interface Call { readonly method: string; readonly path: string; readonly body: unknown }
let calls: Call[] = [];
let routes: Record<string, () => Response> = {};

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sse = (text: string): Response => new Response(text, { headers: { "content-type": "text/event-stream" } });
const ev = (name: string, data: unknown): string => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

function stub(extra: Record<string, () => Response>): void {
  routes = extra;
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, "");
    const method = init?.method ?? "GET";
    const path = url.split("?")[0] ?? url;
    calls.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const route = routes[`${method} ${path}`] ?? routes[path];
    return Promise.resolve(route === undefined ? json({ error: "not stubbed" }, 404) : route());
  }) as unknown as typeof fetch;
}

const SOURCE = { id: "agent-dispatcher", name: "agent-sandbox", url: "http://c/status", timeout_ms: 5000, enabled: true, headers_from_env: {} };
const REPOS = { repos: [{ full_name: "barnuri/secret", privacy: "no-train" }, { full_name: "barnuri/open", privacy: "any" }] };
const session = (over: Record<string, unknown> = {}) => ({
  id: "s-1", title: "Layout question", repos: ["barnuri/secret"], created: "2026-12-13T10:00:00Z", last_activity: new Date().toISOString(), running: false, waiting: false, ...over,
});
const row = (over: Record<string, unknown> = {}) => ({
  id: "m-1", chat_id: "s-1", role: "assistant", content: "", status: "done", error: null, model_used: null, input_tokens: 0, output_tokens: 0,
  cost_usd: null, started_at: null, finished_at: null, created_at: "2026-12-13T10:00:01Z", parts: null, attachments: [], ...over,
});
const question = (state = "pending") => row({
  id: "m-q", role: "tool", status: "done",
  parts: [{ type: "question", id: "call_9", state, asked_at: new Date().toISOString(), questions: [{ header: "Scope", question: "Which package?", multiple: false, allowCustom: false, options: [{ label: "core", description: "the core" }, { label: "web", description: "the ui" }] }] }],
});
const base = {
  "/api/health/sources": () => json({ items: [SOURCE] }),
  "/api/sandbox/repos": () => json(REPOS),
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen="chat" /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}
const posted = (suffix: string): Call | undefined => calls.find((call) => call.method === "POST" && call.path.endsWith(suffix));

beforeEach(() => { calls = []; location.hash = ""; sessionStorage.clear(); });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
afterAll(() => {
  for (const [key, descriptor] of realLayout) {
    if (descriptor !== undefined) Object.defineProperty(proto, key, descriptor);
    else delete proto[key];
  }
});

describe("legacy export", () => {
  test("newChatId still yields a legacy chat id", () => {
    expect(newChatId()).toMatch(/^c-/);
  });
});

describe("Sandbox chat session list", () => {
  test("lists sessions with title, repos, running and waiting badges", async () => {
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session({ running: true }), session({ id: "s-2", title: "Second", repos: ["barnuri/secret", "barnuri/open"], waiting: true })] }),
    });
    mount();
    expect(await screen.findByText("Layout question")).toBeTruthy();
    expect(screen.getByText("Second")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
    expect(screen.getByText("waiting")).toBeTruthy();
    expect(screen.getByText("secret +1")).toBeTruthy();
  });

  test("empty state offers a new chat", async () => {
    stub({ ...base, "/api/sandbox/chat/sessions": () => json({ sessions: [] }) });
    mount();
    expect(await screen.findByText("No chats yet")).toBeTruthy();
  });

  test("a failed list shows the error and a retry", async () => {
    stub({ ...base, "/api/sandbox/chat/sessions": () => json({ error: "dispatcher down" }, 502) });
    mount();
    expect((await screen.findAllByRole("alert"))[0]?.textContent).toContain("Chats failed to load");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  test("no allowed repositories shows the empty state", async () => {
    stub({ ...base, "/api/sandbox/repos": () => json({ repos: [] }) });
    mount();
    expect(await screen.findByText("No repositories allowed yet")).toBeTruthy();
  });
});

describe("Sandbox chat new session and repo picker", () => {
  test("the picker is multi-select, keeps one repo, and creates the session with the chosen set", async () => {
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [] }),
      "POST /api/sandbox/chat/sessions": () => json(session({ repos: ["barnuri/secret", "barnuri/open"] }), 201),
      "/api/sandbox/chat/sessions/s-1": () => json({ session: session({ repos: ["barnuri/secret", "barnuri/open"] }), messages: [] }),
    });
    mount();
    await screen.findByText("No chats yet");
    fireEvent.click(screen.getAllByRole("button", { name: "New chat" })[0] as HTMLElement);
    const boxes = (await screen.findAllByRole("checkbox")) as HTMLInputElement[];
    expect(boxes.length).toBe(2);
    expect(boxes[0]?.checked).toBe(true);
    expect(boxes[0]?.disabled).toBe(true);
    fireEvent.click(boxes[1] as HTMLElement);
    await waitFor(() => expect((screen.getAllByRole("checkbox")[1] as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await waitFor(() => expect(posted("/api/sandbox/chat/sessions")).toBeDefined());
    expect(posted("/api/sandbox/chat/sessions")?.body).toEqual({ repos: ["barnuri/secret", "barnuri/open"] });
    expect(await screen.findByLabelText("Message")).toBeTruthy();
  });

  test("changing the repo set on a session PATCHes it", async () => {
    sessionStorage.setItem("orch.sandbox.chat.session", "s-1");
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session()] }),
      "/api/sandbox/chat/sessions/s-1": () => json({ session: session(), messages: [row({ role: "user", content: "hi", id: "m-0" })] }),
      "PATCH /api/sandbox/chat/sessions/s-1": () => json(session({ repos: ["barnuri/secret", "barnuri/open"] })),
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "barnuri/secret" }));
    const open = (await screen.findAllByRole("checkbox")).find((box) => (box.closest("label")?.textContent ?? "").includes("barnuri/open")) as HTMLElement;
    fireEvent.click(open);
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ repos: ["barnuri/secret", "barnuri/open"] });
  });
});

describe("Sandbox chat transcript", () => {
  test("reload: opens the stored session, renders its transcript with a tool call", async () => {
    sessionStorage.setItem("orch.sandbox.chat.session", "s-1");
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session()] }),
      "/api/sandbox/chat/sessions/s-1": () => json({
        session: session(),
        messages: [
          row({ id: "m-1", role: "user", content: "Where is the router?" }),
          row({ id: "m-2", role: "tool", parts: [{ type: "tool-call", id: "t1", name: "grep", summary: "grep router", state: "done", output: "src/router.ts" }] }),
          row({ id: "m-3", content: "It lives in src/router.ts." }),
        ],
      }),
    });
    mount();
    expect(await screen.findByText("Where is the router?")).toBeTruthy();
    expect(await screen.findByText(/It lives in/)).toBeTruthy();
    expect(screen.getByText("read-only")).toBeTruthy();
  });

  test("sending streams row then deltas into the transcript", async () => {
    let afterSend = false;
    sessionStorage.setItem("orch.sandbox.chat.session", "s-1");
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session()] }),
      "/api/sandbox/chat/sessions/s-1": () => json({ session: session(), messages: afterSend ? [row({ id: "u-1", role: "user", content: "How is it laid out?" }), row({ id: "a-1", content: "One package." })] : [] }),
      "POST /api/sandbox/chat/sessions/s-1/messages": () => { afterSend = true; return sse(
        ev("row", { row: row({ id: "u-1", role: "user", content: "How is it laid out?" }) })
        + ev("row", { row: row({ id: "a-1", status: "streaming" }) })
        + ev("delta", { id: "a-1", text: "One " }) + ev("delta", { id: "a-1", text: "package." })
        + ev("done", {}),
      ); },
    });
    mount();
    fireEvent.change(await screen.findByLabelText("Message"), { target: { value: "How is it laid out?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("One package.")).toBeTruthy());
    expect(posted("/messages")?.body).toEqual({ text: "How is it laid out?" });
    expect(screen.getByText("How is it laid out?")).toBeTruthy();
  });

  test("a rejected send shows the error and keeps the text", async () => {
    sessionStorage.setItem("orch.sandbox.chat.session", "s-1");
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session()] }),
      "/api/sandbox/chat/sessions/s-1": () => json({ session: session(), messages: [] }),
      "POST /api/sandbox/chat/sessions/s-1/messages": () => json({ error: "chat pod unavailable" }, 502),
    });
    mount();
    const box = (await screen.findByLabelText("Message")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getAllByRole("alert").some((el) => (el.textContent ?? "").includes("chat pod unavailable"))).toBe(true), { timeout: 4000 });
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("hello");
  });
});

describe("Sandbox chat question flow", () => {
  test("a pending question is pinned; answering posts to the sandbox endpoint and streams the continuation", async () => {
    sessionStorage.setItem("orch.sandbox.chat.session", "s-1");
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session({ waiting: true })] }),
      "/api/sandbox/chat/sessions/s-1": () => json({ session: session({ waiting: true }), messages: [row({ id: "u", role: "user", content: "scan" }), question()] }),
      "POST /api/sandbox/chat/sessions/s-1/questions/call_9": () => sse(
        ev("row", { row: question("answered") })
        + ev("row", { row: row({ id: "a-9", status: "streaming" }) })
        + ev("delta", { id: "a-9", text: "Reading core now." })
        + ev("done", {}),
      ),
    });
    mount();
    const send = (await screen.findByTestId("question-send")) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/core/));
    await waitFor(() => expect((screen.getByTestId("question-send") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("question-send"));
    await waitFor(() => expect(screen.getByText("Reading core now.")).toBeTruthy());
    expect(posted("/questions/call_9")?.body).toEqual({ answers: [["core"]] });
    expect(calls.some((call) => call.path.includes("/api/questions") || call.path.includes("/api/chats"))).toBe(false);
  });
});

describe("Sandbox chat create task", () => {
  const open = (reply: Response) => {
    sessionStorage.setItem("orch.sandbox.chat.session", "s-1");
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session({ repos: ["barnuri/secret", "barnuri/open"] })] }),
      "/api/sandbox/chat/sessions/s-1": () => json({ session: session({ repos: ["barnuri/secret", "barnuri/open"] }), messages: [row({ id: "u", role: "user", content: "x" }), row({ id: "a", content: "y" })] }),
      "POST /api/sandbox/chat/sessions/s-1/task": () => reply,
    });
  };

  test("a multi-repo chat creates a group, shows it and goes to Tasks", async () => {
    open(json({ group_id: "g-1", children: [{ repo: "barnuri/secret", id: "t-1", issue_url: "u", error: null }, { repo: "barnuri/open", id: null, issue_url: null, error: "boom" }] }, 201));
    mount();
    const create = (await screen.findByRole("button", { name: "Create task from this chat" })) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(posted("/chat/sessions/s-1/task")).toBeDefined());
    await waitFor(() => expect(location.hash).toBe("#/sandbox/tasks"));
    expect(await screen.findByText("Task group g-1: 1 issue created, 1 failed")).toBeTruthy();
  });

  test("a single-repo reply names the task", async () => {
    open(json({ id: "t-3", issue_url: null }, 201));
    mount();
    const create = (await screen.findByRole("button", { name: "Create task from this chat" })) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    expect(await screen.findByText("Task t-3 created from this chat")).toBeTruthy();
  });

  test("a failure stays on the page", async () => {
    open(json({ error: "forbidden_repo" }, 403));
    mount();
    const create = (await screen.findByRole("button", { name: "Create task from this chat" })) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    expect(await screen.findByText("forbidden_repo")).toBeTruthy();
    expect(location.hash).not.toBe("#/sandbox/tasks");
  });
});

describe("Sandbox chat polling", () => {
  test("a running session is polled until the dispatcher reports it finished", async () => {
    sessionStorage.setItem("orch.sandbox.chat.session", "s-poll");
    let gets = 0;
    stub({
      ...base,
      "/api/sandbox/chat/sessions": () => json({ sessions: [session({ id: "s-poll", running: true })] }),
      "/api/sandbox/chat/sessions/s-poll": () => {
        gets += 1;
        return json({
          session: session({ id: "s-poll", running: gets < 2 }),
          messages: [row({ id: "u", role: "user", content: "go" }), row({ id: "a", status: gets < 2 ? "streaming" : "done", content: gets < 2 ? "Thinking" : "All done." })],
        });
      },
    });
    mount();
    expect(await screen.findByText("go")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("All done.")).toBeTruthy(), { timeout: 12_000 });
    expect(gets).toBeGreaterThanOrEqual(2);
  }, 30_000);
});
