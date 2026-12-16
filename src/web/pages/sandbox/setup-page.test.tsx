import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { SetupPage } = await import("./SetupPage");

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const PLAN = {
  id: "p1",
  rows: [
    { name: "WSL2", status: "missing", detail: "d", action: "a" },
    { name: "Docker", status: "present", detail: "d", action: "none" },
    { name: "Helm", status: "present", detail: "d", action: "none" },
  ],
  nextStep: "go",
  upToDate: false,
};

function stub(plan: unknown): void {
  globalThis.fetch = ((input: string) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
    if (path === "/api/capabilities") return Promise.resolve(json({ sandbox: true, sandboxInstall: true }));
    if (path.endsWith("/installer/status")) return Promise.resolve(json({ state: plan === null ? "idle" : "ready", platform: "win32", installerDir: "C:\\x", plan, message: "", exitCode: null, startedAt: null, finishedAt: null, lineCount: 0, lines: [] }));
    return Promise.resolve(json({ error: "not stubbed" }, 404));
  }) as unknown as typeof fetch;
}

function mount(none = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><SetupPage none={none} /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}

beforeEach(() => { localStorage.clear(); window.location.hash = "#/sandbox/setup"; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; window.location.hash = ""; localStorage.clear(); });

describe("Setup page tabs", () => {
  test("shows a tab strip and renders only the active tab", async () => {
    stub(null);
    window.location.hash = "#/sandbox/setup/egress";
    mount();
    await waitFor(() => expect(screen.getByRole("tab", { name: /Egress/ }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.replace(/needs attention/, "").replace(/\d+$/, ""))).toEqual(["Install", "Owner items", "Dispatcher", "GitHub", "Models", "Budget", "Folders", "Egress"]);
    expect(document.querySelector("[data-section=egress]")).not.toBeNull();
    expect(document.querySelector("[data-section=install]")).toBeNull();
  });

  test("a click changes the deep link and the tab, and the host remembers it", async () => {
    stub(null);
    window.location.hash = "#/sandbox/setup/egress";
    mount();
    fireEvent.click(screen.getByRole("tab", { name: /Folders/ }));
    expect(window.location.hash).toBe("#/sandbox/setup/folders");
    expect(localStorage.getItem("orch-setup-tab:local")).toBe("folders");
    await waitFor(() => expect(document.querySelector("[data-section=folders]")).not.toBeNull());
  });

  test("the bare link opens the remembered tab", async () => {
    stub(null);
    localStorage.setItem("orch-setup-tab:local", "budget");
    mount();
    await waitFor(() => expect(document.querySelector("[data-section=budget]")).not.toBeNull());
  });

  test("the bare link opens the first tab that needs attention (Install with missing steps)", async () => {
    stub(PLAN);
    mount();
    await waitFor(() => expect(document.querySelector("[data-section=install]")).not.toBeNull());
    expect(screen.getByRole("tab", { name: /Install/ }).getAttribute("data-level")).toBe("attention");
  });

  test("the Install plan is a summary, with the steps collapsed", async () => {
    stub(PLAN);
    window.location.hash = "#/sandbox/setup/install";
    mount();
    await waitFor(() => expect(screen.getByText("3 steps: 1 missing or outdated, 2 present")).toBeTruthy());
    const trigger = screen.getByRole("button", { name: /Steps \(3\)/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  test("without a local sandbox the install plan stays collapsed and no Apply call to action leads", async () => {
    stub(PLAN);
    mount(true);
    const trigger = await screen.findByRole("button", { name: "Install a sandbox on this PC" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(await screen.findByText("No sandbox on this PC")).toBeTruthy();
  });
});

describe("Setup sub-tabs", () => {
  test("GitHub opens on Token and shows the Auto-merge card on its pill", async () => {
    stub(null);
    window.location.hash = "#/sandbox/setup/github";
    mount();
    await waitFor(() => expect(screen.getByRole("tab", { name: "Token" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getAllByRole("tab", { name: /Token|Repositories|Auto-merge/ }).length).toBe(3);
    expect(screen.queryByRole("heading", { name: /Auto-merge/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Auto-merge" }));
    expect(window.location.hash).toBe("#/sandbox/setup/github/auto-merge");
    await waitFor(() => expect(screen.getAllByRole("heading", { name: /Auto-merge/ }).length).toBeGreaterThan(0));
  });

  test("Models deep link opens that sub-tab, and the main tab click returns to the default", async () => {
    stub(null);
    window.location.hash = "#/sandbox/setup/models/logins";
    mount();
    await waitFor(() => expect(screen.getByRole("tab", { name: "Harness logins" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getAllByRole("tab", { name: /Policy|Keys|Ranking data|Harness logins/ }).length).toBe(4);
    fireEvent.click(screen.getByRole("tab", { name: /^Models/ }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Policy" }).getAttribute("aria-selected")).toBe("true"));
  });
});
