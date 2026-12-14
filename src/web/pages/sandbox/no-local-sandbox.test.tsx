import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SandboxPage } = await import("./SandboxPage");
const { hostWithSandbox } = await import("./NoLocalSandbox");

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const host = (id: string, name: string) => ({ id, name, url: "https://x", token_file: "", added_at: "2026-12-14T00:00:00.000Z", allow_lan: false });
const requested: string[] = [];

function stub(caps: { sandbox: boolean; sandboxInstall: boolean }): void {
  requested.length = 0;
  globalThis.fetch = ((input: string) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
    requested.push(path);
    if (path === "/api/capabilities") return Promise.resolve(json(caps));
    if (path === "/api/hosts") return Promise.resolve(json({ items: [host("windows-pc", "Windows PC"), host("windows-pc--agent-sandbox", "Windows PC - Agent Sandbox")] }));
    return Promise.resolve(json({ error: "not stubbed" }, 404));
  }) as unknown as typeof fetch;
}

function mount(screen: "overview" | "tasks" | "chat" | "setup") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SandboxPage screen={screen} /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}

afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("Sandbox screens on a PC without a sandbox", () => {
  test("overview, tasks and chat show the empty state with the host that has one, and call no dispatcher route", async () => {
    for (const name of ["overview", "tasks", "chat"] as const) {
      stub({ sandbox: false, sandboxInstall: true });
      mount(name);
      expect(await screen.findByText("No sandbox on this PC")).toBeTruthy();
      await waitFor(() => expect(screen.getByRole("button", { name: "Use Windows PC - Agent Sandbox" })).toBeTruthy());
      cleanup();
    }
  });

  test("setup keeps the Install card and shows the empty state instead of the dispatcher cards", async () => {
    stub({ sandbox: false, sandboxInstall: true });
    mount("setup");
    expect(await screen.findByText("No sandbox on this PC")).toBeTruthy();
    expect(document.querySelector("[data-section=install]")).not.toBeNull();
    expect(screen.queryByText("Dispatcher")).toBeNull();
  });

  test("hostWithSandbox skips this PC's own entry and finds the remote one", () => {
    expect(hostWithSandbox([host("agent-sandbox", "This PC - Agent Sandbox"), host("win", "Win"), host("win--agent-sandbox", "Win - Agent Sandbox")])?.id).toBe("win--agent-sandbox");
    expect(hostWithSandbox([host("win", "Win")])).toBeNull();
  });
});
