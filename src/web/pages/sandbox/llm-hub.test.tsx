import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, render, screen, waitFor, configure } = await import("@testing-library/react");
configure({ asyncUtilTimeout: 10_000 });
setDefaultTimeout(15_000);
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { LlmHubCard } = await import("./LlmHubCard");
const { Rail } = await import("../../shell/Rail");
const { selectHost, LOCAL_HOST } = await import("../../api/hosts");

const realFetch = globalThis.fetch;
let hub: Record<string, unknown> = {};
let hubCalls = 0;

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const READY = { state: "ready", url: "http://127.0.0.1:6742", models: 7, message: "", fix: "" };

beforeEach(() => {
  hub = READY;
  hubCalls = 0;
  selectHost(LOCAL_HOST);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/hosts")) return json({ items: [{ id: "r1", name: "Remote", url: "https://100.124.199.113:6725/" }, { id: "lo", name: "Loop", url: "http://127.0.0.1:6724" }] });
    if (url.includes("/capabilities")) return json({ sandbox: true, sandboxInstall: true });
    if (url.includes("/sandbox/llm-hub")) {
      hubCalls += 1;
      return json(hub);
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  selectHost(LOCAL_HOST);
});

const app = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

describe("LlmHubCard", () => {
  test("ready: link to the hub UI and the model count from its API", async () => {
    app(<LlmHubCard />);
    expect(await screen.findByText("7")).toBeTruthy();
    const link = screen.getByRole("link", { name: /Open the llm-hub UI/ });
    expect(link.getAttribute("href")).toBe("http://127.0.0.1:6742");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  test("forward down: shows the exact restart command and no link", async () => {
    hub = { state: "forward_down", url: "http://127.0.0.1:6742", models: null, message: "Nothing listens on http://127.0.0.1:6742. The port-forward to the hub is not running.", fix: "launchctl kickstart -k gui/501/com.barnuri.agent-sandbox" };
    app(<LlmHubCard />);
    expect(await screen.findByText("launchctl kickstart -k gui/501/com.barnuri.agent-sandbox")).toBeTruthy();
    expect(screen.getByText(/port-forward to the hub is not running/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Open the llm-hub UI/ })).toBeNull();
  });

  test("cluster down and UI disabled each show their own message", async () => {
    hub = { state: "cluster_down", url: "http://127.0.0.1:6742", models: null, message: "the hub in the cluster does not answer", fix: "restart-cmd" };
    app(<LlmHubCard />);
    expect(await screen.findByText(/hub in the cluster does not answer/)).toBeTruthy();
    cleanup();
    hub = { state: "ui_disabled", url: "http://127.0.0.1:6742", models: null, message: "serves no web UI", fix: "" };
    app(<LlmHubCard />);
    expect(await screen.findByText(/serves no web UI/)).toBeTruthy();
  });

  test("remote host with a sandbox: the card probes through that host and shows the URL as text", async () => {
    selectHost({ id: "other", name: "Other" });
    app(<LlmHubCard />);
    expect(await screen.findByText("7")).toBeTruthy();
    expect(hubCalls).toBe(1);
    expect(screen.queryByRole("link", { name: /Open the llm-hub UI/ })).toBeNull();
    expect(screen.getByText(/forward runs on that host/)).toBeTruthy();
  });
});

describe("LlmHubCard on a remote host with an address", () => {
  test("links to the hub on the address the host is registered by, not to this Mac's loopback", async () => {
    selectHost({ id: "r1--agent-sandbox", name: "Remote - Agent Sandbox" });
    app(<LlmHubCard />);
    const link = await screen.findByRole("link", { name: /Open the llm-hub UI/ });
    expect(link.getAttribute("href")).toBe("http://100.124.199.113:6742");
  });

  test("a host registered by a loopback address keeps the text, with no link", async () => {
    selectHost({ id: "lo", name: "Loop" });
    app(<LlmHubCard />);
    expect(await screen.findByText(/forward runs on that host/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Open the llm-hub UI/ })).toBeNull();
  });
});

describe("Rail LLM Hub item", () => {
  test("remote host with an address: the LLM Hub item opens that host's hub", async () => {
    selectHost({ id: "r1", name: "Remote" });
    app(<Rail current="#/sandbox/setup" collapsed={false} onToggle={() => {}} />);
    const link = await screen.findByRole("link", { name: "LLM Hub" });
    expect(link.getAttribute("href")).toBe("http://100.124.199.113:6742");
  });

  test("appears after Setup, opens in a new tab", async () => {
    app(<Rail current="#/sandbox/setup" collapsed={false} onToggle={() => {}} />);
    const link = await screen.findByRole("link", { name: "LLM Hub" });
    expect(link.getAttribute("href")).toBe("http://127.0.0.1:6742");
    expect(link.getAttribute("target")).toBe("_blank");
    const labels = Array.from(document.querySelectorAll(".rail-sub a")).map((a) => a.textContent);
    expect(labels).toEqual(["Overview", "Waiting for you", "Tasks", "Board", "Results", "Guardrails", "Quota", "Stats", "Chat", "Setup", "LLM Hub"]);
  });

  test("remote host without an address: no LLM Hub link, the forward is on that host", async () => {
    selectHost({ id: "other", name: "Other" });
    app(<Rail current="#/sandbox/setup" collapsed={false} onToggle={() => {}} />);
    await screen.findByRole("link", { name: "Setup" });
    expect(screen.queryByRole("link", { name: "LLM Hub" })).toBeNull();
  });

  test("hidden when the host is not the sandbox owner", async () => {
    globalThis.fetch = (async () => json({ sandbox: false, sandboxInstall: false })) as unknown as typeof fetch;
    app(<Rail current="#/" collapsed={false} onToggle={() => {}} />);
    await waitFor(() => expect(screen.getByRole("link", { name: "Health" })).toBeTruthy());
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole("link", { name: "LLM Hub" })).toBeNull();
  });
});
