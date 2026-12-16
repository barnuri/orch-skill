import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type { HostRegistration, HostTestResult } from "../../shared/types/hosts";
import { installDom } from "../test/dom";

installDom();

const LOCAL = { id: "local", name: "This PC" };
const list = mock(async () => ({ items: [] as HostRegistration[] }));
const add = mock(async (_input: unknown) => REMOTE);
const remove = mock(async (_id: string) => ({ ok: true }));
const probe = mock(async (_id: string): Promise<HostTestResult> => ({
  id: "remote",
  status: "ok",
  http_status: 200,
  latency_ms: 18,
  remote_version: "9.1",
  message: "remote orch server is healthy",
}));

mock.module("../api/hosts", () => ({
  LOCAL_HOST: LOCAL,
  apiBase: () => "/api",
  sandboxApiBase: () => "/api",
  hostQueryKey: () => "local",
  selectedHostSnapshot: () => LOCAL,
  subscribeSelectedHost: () => () => undefined,
  selectHost: mock(() => undefined),
  hostsApi: { list, add, remove, test: probe },
}));

const { act, cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const UI_WAIT_TIMEOUT = 10_000;
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { ToastProvider } = await import("../components/Toast");
const { HostsPage } = await import("./HostsPage");

const REMOTE: HostRegistration = {
  id: "remote",
  name: "Remote Mac",
  url: "https://remote.example.ts.net:6724",
  token_file: "hidden-token-file",
  added_at: "2026-12-10T10:00:00Z",
  allow_lan: false,
};

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return <QueryClientProvider client={client}><ToastProvider><ConfirmProvider>{children}</ConfirmProvider></ToastProvider></QueryClientProvider>;
}

function fillForm(name = REMOTE.name, address = REMOTE.url, token = "test-token"): void {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Tailscale name or IP"), { target: { value: address } });
  fireEvent.change(screen.getByLabelText("Bearer token"), { target: { value: token } });
}

beforeEach(() => {
  list.mockClear();
  add.mockClear();
  remove.mockClear();
  probe.mockClear();
  list.mockImplementation(async () => ({ items: [] }));
  probe.mockImplementation(async () => ({
    id: "remote",
    status: "ok",
    http_status: 200,
    latency_ms: 18,
    remote_version: "9.1",
    message: "remote orch server is healthy",
  }));
  HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.dispatchEvent(new Event("close")); this.open = false; };
});

afterEach(cleanup);

describe("HostsPage", () => {
  test("adds a host with its name, Tailscale address and token, then clears the token field", async () => {
    render(wrap(<HostsPage />));
    await screen.findByText("No remote hosts yet", {}, { timeout: UI_WAIT_TIMEOUT });
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Add host" }));

    await waitFor(() => expect(add).toHaveBeenCalledTimes(1), { timeout: UI_WAIT_TIMEOUT });
    expect(add).toHaveBeenCalledWith({
      id: "remote-mac",
      name: "Remote Mac",
      url: "https://remote.example.ts.net:6724",
      token: "test-token",
      allow_lan: false,
    });
    await waitFor(() => expect((screen.getByLabelText("Bearer token") as HTMLInputElement).value).toBe(""), { timeout: UI_WAIT_TIMEOUT });
  });

  test("shows the LAN warning and requires explicit confirmation", async () => {
    render(wrap(<HostsPage />));
    await screen.findByText("No remote hosts yet", {}, { timeout: UI_WAIT_TIMEOUT });
    fillForm("LAN host", "127.0.0.1:6724");
    expect(screen.getByText("LAN address detected")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add host" }));
    expect(await screen.findByText(/Enable the explicit LAN access confirmation/, {}, { timeout: UI_WAIT_TIMEOUT })).toBeTruthy();
    expect(add).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("Allow this specific LAN address"));
    fireEvent.click(screen.getByRole("button", { name: "Add host" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith(expect.objectContaining({ allow_lan: true })), { timeout: UI_WAIT_TIMEOUT });
  });

  test("Test disables while probing and shows success and failure results", async () => {
    list.mockImplementation(async () => ({ items: [REMOTE] }));
    let finish: ((result: HostTestResult) => void) | undefined;
    probe.mockImplementation(() => new Promise<HostTestResult>((resolve) => { finish = resolve; }));
    render(wrap(<HostsPage />));
    await screen.findByText("Remote Mac", {}, { timeout: UI_WAIT_TIMEOUT });

    const row = screen.getByText("Remote Mac").closest(".host-row") as HTMLElement | null;
    if (row === null) throw new Error("host row not found");
    fireEvent.click(within(row).getByRole("button", { name: "Test" }));
    expect((within(row).getByRole("button", { name: "Testing…" }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => finish?.({ id: "remote", status: "ok", http_status: 200, latency_ms: 18, remote_version: "9.1", message: "healthy" }));
    expect(await within(row).findByText("Online", {}, { timeout: UI_WAIT_TIMEOUT })).toBeTruthy();
    expect(within(row).getByText("18 ms")).toBeTruthy();
    expect(within(row).getByText("9.1")).toBeTruthy();

    probe.mockImplementation(async () => { throw new Error("remote unavailable"); });
    fireEvent.click(within(row).getByRole("button", { name: "Test" }));
    expect(await within(row).findByText("Unavailable", {}, { timeout: UI_WAIT_TIMEOUT })).toBeTruthy();
    expect(within(row).getByRole("alert").textContent).toContain("remote unavailable");
  });

  test("remove waits for confirmation and removes only after confirm", async () => {
    list.mockImplementation(async () => ({ items: [REMOTE] }));
    render(wrap(<HostsPage />));
    await screen.findByText("Remote Mac", {}, { timeout: UI_WAIT_TIMEOUT });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("dialog").textContent).toContain("deletes its saved token");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => undefined);
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove host" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("remote"), { timeout: UI_WAIT_TIMEOUT });
  });

  test("the built-in Agent Sandbox host is labelled, can be tested, and has no Remove button", async () => {
    list.mockImplementation(async () => ({ items: [REMOTE, { id: "agent-sandbox", name: "Agent Sandbox", url: "http://127.0.0.1:6743", token_file: "", added_at: "2026-12-14T10:00:00Z", allow_lan: false, builtin: true, label: "inside the sandbox cluster" }] }));
    render(wrap(<HostsPage />));
    const row = (await screen.findByText("Agent Sandbox", {}, { timeout: UI_WAIT_TIMEOUT })).closest(".host-row") as HTMLElement;
    expect(row.textContent).toContain("Built in, inside the sandbox cluster");
    expect(row.querySelectorAll("button")).toHaveLength(1);
    expect(row.querySelector("button")?.textContent).toBe("Test");
    expect((screen.getByText("Remote Mac").closest(".host-row") as HTMLElement).querySelectorAll("button")).toHaveLength(2);
  });
});

const { within } = await import("@testing-library/react");
