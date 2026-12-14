import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { HostRegistration } from "../../shared/types/hosts";
import { installDom } from "../test/dom";

installDom();

// mock.module is process-wide: keep every other export real so later test files in this process still see them.
const realQueries = { ...(await import("../api/queries")) };
const realHosts = { ...(await import("../api/hosts")) };

const LOCAL = { id: "local", name: "This PC" };
let selected = LOCAL;
const listeners = new Set<() => void>();
const select = mock((host: { id: string; name: string }) => {
  selected = host;
  for (const listener of listeners) listener();
});
const list = mock(async () => ({ items: [] as HostRegistration[] }));

mock.module("../api/hosts", () => ({
  LOCAL_HOST: LOCAL,
  apiBase: () => (selected.id === LOCAL.id ? "/api" : `/api/remote/${encodeURIComponent(selected.id)}/api`),
  hostQueryKey: () => selected.id,
  selectedHostSnapshot: () => selected,
  subscribeSelectedHost: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  selectHost: select,
  hostsApi: { list },
}));
const clear = mock(() => Promise.resolve());
mock.module("../api/queries", () => ({
  ...realQueries,
  dropEtags: mock(() => undefined),
  queryClient: { clear },
}));

const { act, cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const UI_WAIT_TIMEOUT = 10_000;
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { HostSwitcher, RemoteHostBanner } = await import("./HostSwitcher");
const { api } = await import("../api/client");
const { listDevices } = await import("../pwa/push-client");

const REMOTE: HostRegistration = {
  id: "remote-mac",
  name: "Remote Mac",
  url: "https://remote.example.ts.net:6724",
  token_file: "hidden-token-file",
  added_at: "2026-12-10T10:00:00Z",
  allow_lan: false,
};

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

beforeEach(() => {
  selected = LOCAL;
  listeners.clear();
  list.mockClear();
  select.mockClear();
  clear.mockClear();
  list.mockImplementation(async () => ({ items: [REMOTE] }));
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  // The reload test swaps window.location for a plain object; put the real one back so later tests in this process see it.
  if (originalLocation) Object.defineProperty(window, "location", originalLocation);
});

// Put the real modules back so later test files in this process do not see the mocks.
afterAll(() => {
  mock.module("../api/hosts", () => realHosts);
  mock.module("../api/queries", () => realQueries);
});

const originalFetch = globalThis.fetch;
const originalLocation = Object.getOwnPropertyDescriptor(window, "location");

describe("HostSwitcher", () => {
  test("defaults to This PC, switches to a remote host, and shows the remote banner", async () => {
    render(
      wrap(
        <>
          <HostSwitcher />
          <RemoteHostBanner />
        </>,
      ),
    );
    const switcher = await screen.findByRole("button", { name: "This PC" }, { timeout: UI_WAIT_TIMEOUT });
    expect(switcher).toBeTruthy();
    fireEvent.click(switcher);
    expect(await screen.findByText("Remote Mac", {}, { timeout: UI_WAIT_TIMEOUT })).toBeTruthy();
    const reload = mock(() => undefined);
    Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, reload } });
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Remote Mac/ }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Viewing/).textContent).toContain("Viewing Remote Mac");
    expect(select).toHaveBeenCalledWith(REMOTE);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  test("lists the built-in Agent Sandbox host with its label next to This PC and a remote", async () => {
    const sandbox: HostRegistration = { id: "agent-sandbox", name: "Agent Sandbox", url: "http://127.0.0.1:6743", token_file: "", added_at: "2026-12-14T10:00:00Z", allow_lan: false, builtin: true, label: "inside the sandbox cluster" };
    const nested: HostRegistration = { ...sandbox, id: "remote-mac--agent-sandbox", name: "Remote Mac Agent Sandbox", url: REMOTE.url, via: "remote-mac" };
    list.mockImplementation(async () => ({ items: [REMOTE, sandbox, nested] }));
    render(wrap(<HostSwitcher />));
    fireEvent.click(await screen.findByRole("button", { name: "This PC" }, { timeout: UI_WAIT_TIMEOUT }));
    const item = await screen.findByRole("menuitemradio", { name: /^Agent Sandbox/ }, { timeout: UI_WAIT_TIMEOUT });
    expect(item.textContent).toContain("inside the sandbox cluster");
    expect(screen.getByRole("menuitemradio", { name: /Remote Mac Agent Sandbox/ })).toBeTruthy();
    expect(screen.getAllByRole("menuitemradio").map((node) => node.querySelector("strong")?.textContent)).toEqual(["This PC", "Remote Mac", "Agent Sandbox", "Remote Mac Agent Sandbox"]);
  });

  test("shows loading and turns a slow host list into a retryable state", async () => {
    let resolve: ((value: { items: HostRegistration[] }) => void) | undefined;
    list.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const realSetTimeout = globalThis.setTimeout;
    let fireSlow: (() => void) | undefined;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      if (ms === 8000) {
        fireSlow = fn;
        return 0;
      }
      return realSetTimeout(fn, ms);
    }) as typeof setTimeout;
    try {
      render(wrap(<HostSwitcher />));
      fireEvent.click(await screen.findByRole("button", { name: "This PC" }, { timeout: UI_WAIT_TIMEOUT }));
      expect(screen.getByText("Loading hosts…")).toBeTruthy();
      await act(async () => fireSlow?.());
      expect(screen.getByText(/Still loading/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await act(async () => resolve?.({ items: [REMOTE] }));
      expect(await screen.findByText("Remote Mac", {}, { timeout: UI_WAIT_TIMEOUT })).toBeTruthy();
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("shows a host-list error with retry", async () => {
    list.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    render(wrap(<HostSwitcher />));
    fireEvent.click(await screen.findByRole("button", { name: "This PC" }, { timeout: UI_WAIT_TIMEOUT }));
    expect(await screen.findByText("Hosts could not be loaded.", {}, { timeout: UI_WAIT_TIMEOUT })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2), { timeout: UI_WAIT_TIMEOUT });
    expect(await screen.findByText("Remote Mac", {}, { timeout: UI_WAIT_TIMEOUT })).toBeTruthy();
  });

  test("all API and PWA requests use the selected host base", async () => {
    const requested: string[] = [];
    globalThis.fetch = ((url: string) => {
      requested.push(String(url));
      return Promise.resolve(
        Response.json({
          status: "ok",
          pid: 1,
          bun_version: "1.4.4",
          version: "9.1",
          dashboard_root: ".",
          dashboard_sha: "abc",
          generated_at: "now",
          stale: false,
          source: "local",
          older_than_master: 0,
          dirty: false,
          runs: [],
          items: [],
          devices: [],
        }),
      );
    }) as typeof fetch;
    select(REMOTE);
    await api.getRuns(null);
    await api.getDashboardHealth();
    await listDevices();
    expect(requested).toEqual([
      "/api/remote/remote-mac/api/runs",
      "/api/remote/remote-mac/api/health/dashboard",
      "/api/remote/remote-mac/api/push/subscriptions",
    ]);
  });
});
