import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { SessionChatMessage } from "../../shared/types/chat-envelope";
import type { RunNode } from "../../shared/types/run-node";
import type { RunState } from "../../shared/types/run-state";
import { installDom } from "../test/dom";

const uninstall = installDom();
const { render, cleanup, act } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { ToastProvider } = await import("../components/Toast");
const { NodePanel } = await import("./NodePanel");
const { VirtualMessages } = await import("../chats/VirtualMessages");
const { sessionMessagesFromParts } = await import("./session-messages");

/** happy-dom has no layout: give the thread a 600 px viewport and each row 88 px, as a browser would, so the virtualizer picks a real window. */
const VIEWPORT_PX = 600;
const ROW_PX = 88;
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const isThread = (el: HTMLElement): boolean => el.getAttribute("data-testid") === "thread-scroll";
const layoutHeight = (el: HTMLElement): number => (isThread(el) ? VIEWPORT_PX : el.classList.contains("thread-item") ? ROW_PX : 0);
const LAYOUT_PROPS = ["clientHeight", "offsetHeight", "clientWidth", "offsetWidth"] as const;
const realLayout = LAYOUT_PROPS.map((key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const);
for (const key of LAYOUT_PROPS) {
  Object.defineProperty(proto, key, {
    configurable: true,
    get(this: HTMLElement) {
      return key.endsWith("Width") ? 800 : layoutHeight(this);
    },
  });
}

const realFetch = globalThis.fetch;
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

/** Events in the large transcript: over the 1000-event mark the design promised to time. */
const EVENTS = 1200;
/** Budgets for happy-dom on a shared, loaded machine; a non-virtualized list of 1200 rows takes seconds. */
const FIRST_RENDER_MS = 1500;
const APPEND_MS = 400;
/** Rows a virtualized thread may mount at once (visible window plus overscan), whatever the transcript length. */
const MAX_MOUNTED_ROWS = 40;

const iso = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString();
const node = (over: Partial<RunNode>): RunNode => ({ id: "n1", label: "Node one", status: "running", profile: null, adapter: "claude", job_id: "j1", started: iso(5000), finished: null, error: null, log_tail: [], ...over });
const runOf = (nodes: RunNode[]): RunState => ({ run_id: "r1", title: "T", harness_session: "", started: iso(60_000), finished: null, status: "running", nodes, edges: [] });

/** A claude-style transcript: user prompt, then assistant turns with reasoning, text and a tool call. */
function transcript(count: number): SessionChatMessage[] {
  return Array.from({ length: count }, (_, index): SessionChatMessage => {
    if (index % 3 === 0) {
      return { id: `m${index}`, role: "user", timestamp: iso(count - index), parts: [{ type: "text", text: `prompt ${index}` }] };
    }
    return {
      id: `m${index}`,
      role: "assistant",
      timestamp: iso(count - index),
      parts: [
        { type: "reasoning", text: `thinking about step ${index}` },
        { type: "text", text: `**step ${index}** done` },
        { type: "tool-call", id: `t${index}`, name: "Read", summary: `file${index}.ts`, input: { file_path: `file${index}.ts` }, output: "ok", state: "done" },
      ],
    };
  });
}

interface Routes {
  chat: { status: number; body: unknown };
  log: { status: number; body: unknown };
}

function serve(routes: Routes): { urls: string[] } {
  const seen = { urls: [] as string[] };
  globalThis.fetch = ((url: string) => {
    const path = String(url);
    seen.urls.push(path);
    const json = (body: unknown, status: number) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
    if (path.endsWith("/jobs/j1/chat")) {
      return json(routes.chat.body, routes.chat.status);
    }
    if (path.endsWith("/jobs/j1/log")) {
      return json(routes.log.body, routes.log.status);
    }
    if (path.endsWith("/messages")) {
      return json({ messages: [] }, 200);
    }
    return json({ error: "not found" }, 404);
  }) as unknown as typeof fetch;
  return seen;
}

const chatEnvelope = (messages: SessionChatMessage[]) => ({ job_id: "j1", session: "ses_1", turns: [{ id: "turn1" }], messages, truncated: false });
const logEnvelope = (text: string) => ({ job_id: "j1", session: "ses_1", text, truncated: false, bytes: text.length });

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 150));
  });

function mount(client: InstanceType<typeof QueryClient>, n: RunNode) {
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

/** Polls until `ready` holds (5 ms steps, 3 s cap), so the timing ends when the rows appear, not after a fixed sleep. */
async function until(ready: () => boolean): Promise<void> {
  const deadline = performance.now() + 3000;
  while (!ready() && performance.now() < deadline) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 5));
    });
  }
}

const threadHeight = (root: ParentNode): number => Number.parseFloat((root.querySelector(".thread-inner") as HTMLElement | null)?.style.height ?? "0");

const quietClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });

describe("NodePanel session: chat vs ANSI fallback", () => {
  test("a job with a chat transcript renders the chat UI: user and assistant messages and tool rows", async () => {
    const seen = serve({ chat: { status: 200, body: chatEnvelope(transcript(4)) }, log: { status: 200, body: logEnvelope("raw\n") } });
    const view = mount(quietClient(), node({}));
    await settle();
    expect(seen.urls.some((u) => u.endsWith("/jobs/j1/chat"))).toBe(true);
    const list = view.container.querySelector("#node-chat-list");
    expect(list).not.toBeNull();
    expect(list?.querySelector("[data-testid=thread-scroll]")).not.toBeNull();
    const chatTab = [...view.container.querySelectorAll("button.session-tab")].find((b) => b.textContent === "Chat") as HTMLButtonElement;
    expect(chatTab.disabled).toBe(false);
    expect(chatTab.getAttribute("aria-pressed")).toBe("true");
    const text = list?.textContent ?? "";
    expect(text).toContain("prompt 0");
    expect(text).toContain("Read");
    expect(view.container.querySelector(".job-transcript")).toBeNull();
  });

  test("no chat (404) builds chat from the job log and keeps ANSI output in the raw view", async () => {
    serve({ chat: { status: 404, body: { error: "no chat" } }, log: { status: 200, body: logEnvelope("starting work\n$ bun test\nall tests pass\n\u001b[31mred failure\u001b[0m\n\u001b[1mbold\u001b[0m") } });
    const view = mount(quietClient(), node({ adapter: "opencode" }));
    await settle();
    const list = view.container.querySelector("#node-chat-list");
    expect(list).not.toBeNull();
    expect(list?.textContent).toContain("starting work");
    expect(list?.textContent).toContain("all tests pass");
    expect(list?.querySelector("[data-testid=tool-card]")?.textContent).toContain("bun test");
    const chatTab = [...view.container.querySelectorAll("button.session-tab")].find((b) => b.textContent === "Chat") as HTMLButtonElement;
    expect(chatTab.disabled).toBe(false);
    expect(chatTab.getAttribute("aria-pressed")).toBe("true");

    act(() => chatTab.nextElementSibling?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const log = view.container.querySelector(".job-transcript[role=log]");
    expect(log).not.toBeNull();
    expect(log?.textContent).toContain("starting work");
    expect(log?.textContent).not.toContain("\u001b");
    expect(log?.querySelector(".ansi-error-fg-1")?.textContent).toBe("red failure");
    expect(log?.querySelector(".ansi-bold")?.textContent).toBe("bold");
  });
});

describe("chat render timing over 1000 events", () => {
  test(`VirtualMessages renders ${EVENTS} events within ${FIRST_RENDER_MS}ms and live-appends one within ${APPEND_MS}ms`, () => {
    const messages = sessionMessagesFromParts(transcript(EVENTS), "j1");
    expect(messages.length).toBeGreaterThan(EVENTS);
    const props = { hasOlder: false, loadingOlder: false, onLoadOlder: async () => {}, onOpenImage: () => {}, onRetry: () => {} };

    let started = performance.now();
    let view!: ReturnType<typeof render>;
    act(() => {
      view = render(<VirtualMessages messages={messages} {...props} />);
    });
    const firstMs = performance.now() - started;

    const heightBefore = threadHeight(view.container);
    const mounted = view.container.querySelectorAll(".thread-item").length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThanOrEqual(MAX_MOUNTED_ROWS);

    const appended = [...messages, ...sessionMessagesFromParts([{ id: "live", role: "assistant", timestamp: iso(0), parts: [{ type: "text", text: "new event" }] }], "j1")];
    started = performance.now();
    act(() => {
      view.rerender(<VirtualMessages messages={appended} {...props} />);
    });
    const appendMs = performance.now() - started;

    console.log(`[perf] VirtualMessages ${messages.length} rows: first render ${firstMs.toFixed(1)}ms, live append ${appendMs.toFixed(1)}ms, mounted rows ${mounted}`);
    expect(firstMs).toBeLessThan(FIRST_RENDER_MS);
    expect(appendMs).toBeLessThan(APPEND_MS);
    expect(threadHeight(view.container)).toBeGreaterThan(heightBefore);
    expect(view.container.querySelectorAll(".thread-item").length).toBeLessThanOrEqual(MAX_MOUNTED_ROWS);
  });

  test(`NodePanel shows a ${EVENTS}-event chat and a live refetch with one more event, virtualized and within budget`, async () => {
    const events = transcript(EVENTS);
    let body = chatEnvelope(events);
    serve({ chat: { status: 200, body: null }, log: { status: 200, body: logEnvelope("") } });
    const routed = globalThis.fetch;
    globalThis.fetch = ((url: string) => (String(url).endsWith("/jobs/j1/chat") ? Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) : routed(url as never))) as unknown as typeof fetch;

    const client = quietClient();
    let started = performance.now();
    const view = mount(client, node({}));
    await until(() => view.container.querySelector("#node-chat-list .thread-item") !== null);
    const firstMs = performance.now() - started;
    const heightBefore = threadHeight(view.container);
    const list = view.container.querySelector("#node-chat-list");
    expect(list).not.toBeNull();
    expect(list?.querySelectorAll(".thread-item").length ?? 0).toBeGreaterThan(0);
    expect(list?.querySelectorAll(".thread-item").length ?? 0).toBeLessThanOrEqual(MAX_MOUNTED_ROWS);

    body = chatEnvelope([...events, { id: "live", role: "assistant", timestamp: iso(0), parts: [{ type: "text", text: "live event" }] }]);
    started = performance.now();
    await act(async () => {
      await client.refetchQueries();
    });
    await until(() => threadHeight(view.container) > heightBefore);
    const appendMs = performance.now() - started;
    expect(threadHeight(view.container)).toBeGreaterThan(heightBefore);
    expect(view.container.querySelector("#node-chat-list")).not.toBeNull();
    expect(view.container.querySelectorAll("#node-chat-list .thread-item").length).toBeLessThanOrEqual(MAX_MOUNTED_ROWS);

    console.log(`[perf] NodePanel ${EVENTS}-event chat: fetch+first paint ${firstMs.toFixed(1)}ms, live refetch+render ${appendMs.toFixed(1)}ms`);
    expect(firstMs).toBeLessThan(FIRST_RENDER_MS);
    expect(appendMs).toBeLessThan(FIRST_RENDER_MS);
  });
});
