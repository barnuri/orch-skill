import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { RunNode } from "../../shared/types/run-node";
import type { RunState } from "../../shared/types/run-state";
import { mergeActivity, type ActivityMessage } from "../lib/owner-activity";
import { installDom } from "../test/dom";

const uninstall = installDom();
const { render, cleanup, act, fireEvent } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { ToastProvider } = await import("../components/Toast");
const { NodePanel: RawPanel } = await import("./NodePanel");

/** happy-dom has no layout: a 600 px thread viewport and 88 px rows, so the virtualizer renders rows. */
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const layoutHeight = (el: HTMLElement): number => (el.getAttribute("data-testid") === "thread-scroll" ? 600 : el.classList.contains("thread-item") ? 88 : 0);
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
});
afterAll(() => {
  for (const [key, descriptor] of realLayout) {
    if (descriptor !== undefined) Object.defineProperty(proto, key, descriptor);
    else delete proto[key];
  }
  uninstall();
});

const iso = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString();
const node = (over: Partial<RunNode>): RunNode => ({ id: "n1", label: "Node one", status: "done", profile: null, adapter: null, job_id: null, started: iso(5000), finished: null, error: null, log_tail: [], ...over });
const runOf = (nodes: RunNode[]): RunState => ({ run_id: "r1", title: "T", harness_session: "", started: iso(60_000), finished: null, status: "running", nodes, edges: [] });
const mount = (n: RunNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <ConfirmProvider>
          <RawPanel run={runOf([n])} selectedId="n1" maxAttempts={5} flash={0} />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
const msg = (seq: number, text: string): ActivityMessage => ({ id: `m${seq}`, seq, role: "assistant", time: iso(1000), parts: [{ kind: "text", text }] });
const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 150));
  });

/** Live window = seq 21-22; `?before=21` = seq 1-2 and the session start. */
function serve(): string[] {
  const urls: string[] = [];
  globalThis.fetch = ((url: string) => {
    urls.push(String(url));
    const older = String(url).includes("before=21");
    const body = older
      ? { state: "ok", next: "m2", older: null, messages: [msg(1, "the very first message"), msg(2, "second message")] }
      : { state: "ok", next: "m22", older: "21", messages: [msg(21, "recent message"), msg(22, "newest message")] };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  }) as unknown as typeof fetch;
  return urls;
}

describe("owner session history", () => {
  test("older messages load on demand back to the session start", async () => {
    const urls = serve();
    const view = mount(node({ owner: "ses_live" }));
    await settle();
    const text = () => view.container.textContent ?? "";
    expect(text()).toContain("newest message");
    expect(text()).not.toContain("the very first message");
    expect(text()).not.toContain("Start of the conversation");
    const button = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Load earlier messages");
    expect(button).toBeTruthy();
    fireEvent.click(button as HTMLButtonElement);
    await settle();
    expect(urls.some((u) => u.endsWith("/runs/r1/nodes/n1/activity?before=21"))).toBe(true);
    expect(text()).toContain("the very first message");
    expect(text().indexOf("the very first message")).toBeLessThan(text().indexOf("newest message"));
    expect(text()).toContain("Start of the conversation");
    expect([...view.container.querySelectorAll("button")].some((b) => b.textContent === "Load earlier messages")).toBe(false);
  });
});

describe("mergeActivity", () => {
  test("keeps every message, updates known ids in place and orders by seq", () => {
    const known = [msg(3, "a"), msg(4, "b")];
    expect(mergeActivity(known, [msg(4, "b2"), msg(5, "c")], "newer").map((m) => [m.seq, m.parts[0]?.text])).toEqual([[3, "a"], [4, "b2"], [5, "c"]]);
    expect(mergeActivity(known, [msg(1, "x"), msg(2, "y")], "older").map((m) => m.seq)).toEqual([1, 2, 3, 4]);
  });
  test("without seq, older pages go first and newer last", () => {
    const plain = (id: string): ActivityMessage => ({ id, role: "assistant", time: null, parts: [] });
    expect(mergeActivity([plain("b")], [plain("a")], "older").map((m) => m.id)).toEqual(["a", "b"]);
    expect(mergeActivity([plain("b")], [plain("c")], "newer").map((m) => m.id)).toEqual(["b", "c"]);
  });
});

describe("useActivityThread", () => {
  test("a live window that jumped past the known messages is back-filled, with no gap", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { useActivityThread } = await import("./use-activity-thread");
    const pages: Record<string, ActivityMessage[]> = {
      "30": [msg(28, "c"), msg(29, "c")],
      "28": [22, 23, 24, 25, 26, 27].map((n) => msg(n, "b")),
    };
    globalThis.fetch = ((url: string) => {
      const before = /before=(\d+)/.exec(String(url))?.[1] ?? "";
      const messages = pages[before] ?? [];
      const body = { state: "ok", next: null, older: messages.length > 0 ? String(messages[0]!.seq) : null, messages };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    }) as unknown as typeof fetch;
    const first = { state: "ok" as const, next: "m22", older: "21", messages: [msg(21, "a"), msg(22, "a")] };
    const hook = renderHook(({ body }) => useActivityThread("r1", "n1", body), { initialProps: { body: first } });
    await settle();
    expect(hook.result.current.messages.map((m) => m.seq)).toEqual([21, 22]);
    expect(hook.result.current.hasOlder).toBe(true);
    hook.rerender({ body: { state: "ok", next: "m31", older: "30", messages: [msg(30, "d"), msg(31, "d")] } });
    await settle();
    expect(hook.result.current.messages.map((m) => m.seq)).toEqual(Array.from({ length: 11 }, (_, i) => i + 21));
    expect(hook.result.current.hasOlder).toBe(true);
  });
});
