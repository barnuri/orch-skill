import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { RunNode } from "../../shared/types/run-node";
import type { RunState } from "../../shared/types/run-state";
import { installDom } from "../test/dom";

const uninstall = installDom();
const { render, cleanup, act } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { ToastProvider } = await import("../components/Toast");
const { NodePanel } = await import("./NodePanel");

const realFetch = globalThis.fetch;
/** happy-dom has no layout: give the thread a 600 px viewport and each row 88 px so the virtualizer mounts rows. */
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const LAYOUT_PROPS = ["clientHeight", "offsetHeight", "clientWidth", "offsetWidth"] as const;
const realLayout = LAYOUT_PROPS.map((key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const);
for (const key of LAYOUT_PROPS) {
  Object.defineProperty(proto, key, {
    configurable: true,
    get(this: HTMLElement) {
      if (key.endsWith("Width")) return 800;
      return this.getAttribute("data-testid") === "thread-scroll" ? 600 : this.classList.contains("thread-item") ? 88 : 0;
    },
  });
}
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  localStorage.clear();
});
afterAll(() => {
  for (const [key, descriptor] of realLayout) {
    if (descriptor !== undefined) Object.defineProperty(proto, key, descriptor);
    else delete proto[key];
  }
  uninstall();
});

const iso = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString();
const node = (over: Partial<RunNode>): RunNode => ({ id: "n1", label: "Node one", status: "done", profile: null, adapter: "opencode", job_id: "j1", started: iso(5000), finished: iso(0), error: null, log_tail: [], ...over });
const runOf = (nodes: RunNode[]): RunState => ({ run_id: "r1", title: "T", harness_session: "", started: iso(60_000), finished: null, status: "running", nodes, edges: [] });

/** The reduced activity of an opencode v2 session: user prompt, then reasoning, a shell tool with output, and Markdown text. */
const activity = {
  state: "ok",
  next: "m2",
  messages: [
    { id: "m1", role: "user", time: iso(3000), parts: [{ kind: "text", text: "List the files" }] },
    {
      id: "m2",
      role: "assistant",
      time: iso(2000),
      parts: [
        { kind: "reasoning", text: "I should run ls first." },
        { kind: "tool", id: "call_1", tool: "shell", text: "ls", input: { command: "ls" }, output: "a.ts\nb.ts", state: "done" },
        { kind: "text", text: "**Two** files." },
      ],
    },
    { id: "m3", role: "idle", time: iso(1000), parts: [] },
  ],
};

function serve(paging: { older: string; before: unknown } | null = null): string[] {
  const urls: string[] = [];
  globalThis.fetch = ((url: string) => {
    const path = String(url);
    urls.push(path);
    const json = (body: unknown, status: number) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
    if (path.endsWith("/jobs/j1/chat")) return json({ error: "not found" }, 404);
    if (path.endsWith("/jobs/j1/log")) return json({ job_id: "j1", session: "s", text: "raw output\n", truncated: false, bytes: 11 }, 200);
    if (paging !== null && path.includes("/runs/r1/nodes/n1/activity?before=")) return json(paging.before, 200);
    if (path.endsWith("/runs/r1/nodes/n1/activity")) return json(paging === null ? activity : { ...activity, older: paging.older }, 200);
    if (path.endsWith("/messages")) return json({ messages: [] }, 200);
    return json({ error: "not found" }, 404);
  }) as unknown as typeof fetch;
  return urls;
}

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 200));
  });

function mount(n: RunNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ConfirmProvider>
          <NodePanel run={runOf([n])} selectedId="n1" maxAttempts={5} flash={0} />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const tab = (root: HTMLElement, label: string) => [...root.querySelectorAll("button.session-tab")].find((b) => b.textContent === label) as HTMLButtonElement;

describe("NodePanel session: opencode job node with a bound session", () => {
  test("no JSONL chat (404) reads the bound opencode session and renders reasoning, tool and Markdown in the chat UI", async () => {
    const urls = serve();
    const view = mount(node({ owner_kind: "session", owner_id: "ses_abc123" }));
    await settle();
    expect(urls.some((u) => u.endsWith("/runs/r1/nodes/n1/activity"))).toBe(true);
    const list = view.container.querySelector("#node-chat-list");
    expect(list).not.toBeNull();
    expect(list?.querySelector("[data-testid=thread-scroll]")).not.toBeNull();
    const text = list?.textContent ?? "";
    expect(text).toContain("List the files");
    expect(text).toContain("shell");
    expect(list?.querySelector("[data-testid=reasoning]")).not.toBeNull();
    expect(list?.querySelector("[data-testid=tool-card]")?.textContent).toContain("ls");
    expect(list?.querySelector("[data-streamdown=strong]")?.textContent).toBe("Two");
    expect(tab(view.container, "Chat").disabled).toBe(false);
    expect(tab(view.container, "Chat").getAttribute("aria-pressed")).toBe("true");
    expect(tab(view.container, "Output").disabled).toBe(false);
  });

  test("an older cursor shows Load earlier messages, and a click pages the older opencode history into the chat", async () => {
    const urls = serve({
      older: "m1",
      before: { state: "ok", next: "m0", older: null, messages: [{ id: "m0", role: "user", time: iso(9000), parts: [{ kind: "text", text: "First prompt of the session" }] }] },
    });
    const view = mount(node({ owner_kind: "session", owner_id: "ses_abc123" }));
    await settle();
    const button = () => [...view.container.querySelectorAll("#node-chat-list button")].find((b) => b.textContent === "Load earlier messages") as HTMLButtonElement | undefined;
    expect(button()).toBeDefined();
    expect(view.container.textContent).not.toContain("First prompt of the session");
    await act(async () => {
      button()?.click();
      await new Promise((done) => setTimeout(done, 200));
    });
    expect(urls.some((u) => u.endsWith("/runs/r1/nodes/n1/activity?before=m1"))).toBe(true);
    expect(view.container.textContent).toContain("First prompt of the session");
    expect(button()).toBeUndefined();
  });

  test("an opencode job node with no bound session builds chat from raw output and never asks for activity", async () => {
    const urls = serve();
    const view = mount(node({ owner_kind: "job", owner_id: "j1" }));
    await settle();
    expect(urls.some((u) => u.endsWith("/activity"))).toBe(false);
    expect(view.container.querySelector("#node-chat-list")?.textContent).toContain("raw output");
    expect(tab(view.container, "Chat").disabled).toBe(false);
    expect(tab(view.container, "Chat").getAttribute("aria-pressed")).toBe("true");
  });
});
