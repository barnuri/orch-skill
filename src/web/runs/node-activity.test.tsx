import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { RunNode } from "../../shared/types/run-node";
import type { RunState } from "../../shared/types/run-state";
import { installDom } from "../test/dom";

const uninstall = installDom();
/** happy-dom has no layout: a 600 px thread viewport and 88 px rows, so the VirtualMessages virtualizer renders rows. */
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
const { render, screen, cleanup, act } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { ToastProvider } = await import("../components/Toast");
const { NodePanel: RawPanel } = await import("./NodePanel");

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
const node = (over: Partial<RunNode>): RunNode => ({ id: "n1", label: "Node one", status: "running", profile: null, adapter: null, job_id: null, started: iso(5000), finished: null, error: null, log_tail: [], ...over });
const runOf = (nodes: RunNode[]): RunState => ({ run_id: "r1", title: "T", harness_session: "", started: iso(60_000), finished: null, status: "running", nodes, edges: [] });

const Panel = (props: React.ComponentProps<typeof RawPanel>) => (
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <ConfirmProvider>
        <RawPanel {...props} />
      </ConfirmProvider>
    </ToastProvider>
  </QueryClientProvider>
);
const mount = (n: RunNode) => render(<Panel run={runOf([n])} selectedId="n1" maxAttempts={5} flash={0} />);

function serve(body: unknown, status = 200): { urls: string[] } {
  const seen = { urls: [] as string[] };
  globalThis.fetch = ((url: string) => {
    seen.urls.push(String(url));
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  }) as unknown as typeof fetch;
  return seen;
}
const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 150));
  });

describe("node activity panel", () => {
  test("live activity renders the chat UI: messages oldest first, tool calls as collapsed cards", async () => {
    const seen = serve({
      state: "ok",
      next: "m2",
      messages: [
        { id: "m1", role: "assistant", time: iso(4000), parts: [{ kind: "text", text: "reading the spec" }] },
        { id: "m2", role: "assistant", time: iso(1000), parts: [{ kind: "tool", tool: "bash", text: "bun test" }] },
      ],
    });
    const view = mount(node({ owner: "ses_live" }));
    await settle();
    expect(seen.urls.some((u) => u.endsWith("/runs/r1/nodes/n1/activity"))).toBe(true);
    const thread = view.container.querySelector(".node-activity [data-testid=thread-scroll]") as HTMLElement;
    expect(thread).not.toBeNull();
    expect(view.container.querySelector(".node-activity [role=log]")).toBeNull();
    expect(thread.querySelectorAll(".thread-item").length).toBeGreaterThan(0);
    const text = thread.textContent ?? "";
    expect(text).toContain("reading the spec");
    const cards = thread.querySelectorAll("[data-testid=tool-card]");
    expect(cards.length).toBe(1);
    expect(cards[0]?.querySelector(".tool-name")?.textContent).toBe("bash");
    expect(cards[0]?.querySelector(".tool-toggle")?.getAttribute("aria-expanded")).toBe("false");
    expect(text.indexOf("reading the spec")).toBeLessThan(text.indexOf("bash"));
    expect(screen.getByText(/latest activity/)).toBeTruthy();
  });

  test("a gone owner says the session no longer exists", async () => {
    serve({ state: "gone", messages: [], next: null });
    const view = mount(node({ owner: "ses_dead" }));
    await settle();
    expect(view.container.textContent).toContain("The owner session no longer exists.");
    expect(view.container.querySelectorAll(".thread-item").length).toBe(0);
  });

  test("an unknown owner says opencode is unreachable", async () => {
    serve({ state: "unknown", messages: [], next: null });
    const view = mount(node({ owner: "ses_x" }));
    await settle();
    expect(view.container.textContent).toContain("opencode is unreachable");
  });

  test("an inline node lists its notes and never asks for activity", async () => {
    const seen = serve({});
    const view = mount(node({ owner: "coordinator", progress: "2/5", notes: [{ at: iso(2000), text: "wrote the migration" }, { at: iso(1000), text: "ran the checks" }] }));
    await settle();
    expect(seen.urls.some((u) => u.includes("/activity"))).toBe(false);
    const text = view.container.textContent ?? "";
    expect(text).toContain("Done inline by the orchestrator");
    expect(text).toContain("progress 2/5");
    expect(text).toContain("wrote the migration");
    expect(text).toContain("ran the checks");
  });

  test("an inline node without notes says so", async () => {
    serve({});
    const view = mount(node({ owner: null }));
    await settle();
    expect(view.container.textContent).toContain("No notes were recorded.");
  });
});
