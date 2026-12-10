import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { act, cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { ToastProvider } = await import("../../components/Toast");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { SetupGate } = await import("./SetupGate");
const { SetupPage } = await import("./SetupPage");
const { ReposPage } = await import("./ReposPage");

afterEach(() => cleanup());

const SCREENS = ["overview", "cluster", "models", "harnesses", "accounts", "github", "repos", "review"] as const;

describe("SetupGate states", () => {
  test("loading shows a busy loader without slow note", () => {
    render(<SetupGate state="loading" label="Cluster"><p>body</p></SetupGate>);
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText(/Still loading/)).toBeNull();
    expect(screen.queryByText("body")).toBeNull();
  });

  test("slow load after 8 s offers retry", async () => {
    const calls: number[] = [];
    const realSet = globalThis.setTimeout;
    let fire: (() => void) | undefined;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => { if (ms === 8000) { fire = fn; return 0; } return realSet(fn, ms); }) as typeof setTimeout;
    try {
      render(<SetupGate state="loading" label="Models" onRetry={() => calls.push(1)}><p>body</p></SetupGate>);
      expect(fire).toBeDefined();
      await act(async () => { fire?.(); });
      expect(screen.getByText(/Still loading/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(calls).toHaveLength(1);
    } finally {
      globalThis.setTimeout = realSet;
    }
  });

  test("error shows message and retry", () => {
    let retried = 0;
    render(<SetupGate state="error" label="Accounts" message="502 from llm-hub" onRetry={() => { retried += 1; }}><p>body</p></SetupGate>);
    expect(screen.getByRole("alert").textContent).toContain("502 from llm-hub");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retried).toBe(1);
  });

  test("empty shows the empty state and ready shows children", () => {
    const view = render(<SetupGate state="empty" label="providers" message="Add a key."><p>body</p></SetupGate>);
    expect(screen.getByText("No providers yet")).toBeTruthy();
    view.rerender(<SetupGate state="ready" label="providers"><p>body</p></SetupGate>);
    expect(screen.getByText("body")).toBeTruthy();
  });
});

describe("setup pages", () => {
  test("every screen renders inside the router entry without crashing", () => {
    const dialog = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    for (const name of SCREENS) {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(<QueryClientProvider client={client}><ToastProvider><SetupPage screen={name} /></ToastProvider></QueryClientProvider>);
      expect(screen.queryByText("This page failed to render")).toBeNull();
      view.unmount();
    }
    HTMLDialogElement.prototype.showModal = dialog;
  });

  test("repos with no App shows the setup empty state", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ configured: false, id: null, slug: null, name: null, html_url: null, has_user_token: false, manifest: {} }), { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    try {
      render(<QueryClientProvider client={client}><ToastProvider><ReposPage /></ToastProvider></QueryClientProvider>);
      expect(await screen.findByText("Create a GitHub App first")).toBeTruthy();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("error boundary catches a crashing screen and resets on route change", () => {
    const spy = spyOn(console, "error").mockImplementation(() => undefined);
    const { ErrorBoundary } = require("../../components/ErrorBoundary");
    function Boom(): never { throw new Error("boom"); }
    const view = render(<ErrorBoundary resetKey="cluster"><Boom /></ErrorBoundary>);
    expect(screen.getByRole("alert").textContent).toContain("boom");
    view.rerender(<ErrorBoundary resetKey="models"><p>ok</p></ErrorBoundary>);
    expect(screen.getByText("ok")).toBeTruthy();
    spy.mockRestore();
  });
});

describe("setup route key", () => {
  test("each setup screen has its own key so navigation re-renders", async () => {
    const { parseRoute, routeKey } = await import("../../router/route");
    expect(routeKey(parseRoute("#/setup/models"))).not.toBe(routeKey(parseRoute("#/setup/repos")));
  });
});
