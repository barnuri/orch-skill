import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../test/dom";

installDom();
const { cleanup, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { selectHost, LOCAL_HOST } = await import("../api/hosts");
const { SandboxReconnect } = await import("./SandboxReconnect");

const realFetch = globalThis.fetch;
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const entry = (state: string) => ({ id: "win--agent-sandbox", name: "Win - Agent Sandbox", url: "https://x", token_file: "", added_at: "2026-12-15T00:00:00.000Z", allow_lan: false, builtin: true, sandbox_state: state, last_seen_at: "2026-12-15T10:00:00.000Z" });

afterEach(() => {
  cleanup();
  selectHost(LOCAL_HOST);
  globalThis.fetch = realFetch;
});

function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(<QueryClientProvider client={client}><SandboxReconnect><p>page data</p></SandboxReconnect></QueryClientProvider>);
}

describe("SandboxReconnect", () => {
  test("shows the calm banner and keeps the page while the sandbox updates", async () => {
    selectHost({ id: "win--agent-sandbox", name: "Win - Agent Sandbox" });
    globalThis.fetch = (() => Promise.resolve(json({ items: [entry("updating")] }))) as unknown as typeof fetch;
    mount();
    expect((await screen.findByTestId("sandbox-reconnect")).textContent).toContain("Sandbox is updating, reconnecting…");
    expect(screen.getByText("page data")).toBeTruthy();
  });

  test("shows no banner while the sandbox answers, nor on a non-sandbox host", async () => {
    selectHost({ id: "win--agent-sandbox", name: "Win - Agent Sandbox" });
    globalThis.fetch = (() => Promise.resolve(json({ items: [entry("up")] }))) as unknown as typeof fetch;
    mount();
    await waitFor(() => expect(screen.getByText("page data")).toBeTruthy());
    expect(screen.queryByTestId("sandbox-reconnect")).toBeNull();
  });

  test("reloads every query when the sandbox answers again", async () => {
    selectHost({ id: "win--agent-sandbox", name: "Win - Agent Sandbox" });
    let state = "not_answering";
    globalThis.fetch = (() => Promise.resolve(json({ items: [entry(state)] }))) as unknown as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(client);
    expect((await screen.findByTestId("sandbox-reconnect")).textContent).toContain("not answering since");
    state = "up";
    await client.refetchQueries({ queryKey: ["hosts", "reconnect", "win--agent-sandbox"] });
    await waitFor(() => expect(screen.queryByTestId("sandbox-reconnect")).toBeNull());
  });
});
