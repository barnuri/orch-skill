import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { parseRoute } = await import("../../router/route");
const { AccountsPage } = await import("./AccountsPage");
const { ClusterPage } = await import("./ClusterPage");
const { GithubAppPage } = await import("./GithubAppPage");
const { HarnessesSetupPage } = await import("./HarnessesSetupPage");
const { ModelsPage } = await import("./ModelsPage");
const { ReposPage } = await import("./ReposPage");
const { ReviewPage } = await import("./ReviewPage");
const { SetupOverview } = await import("./SetupOverview");
const { persistRepoPolicy, readRepoPolicy } = await import("./setup-state");

const realFetch = globalThis.fetch;
let calls: Array<{ method: string; url: string; body: unknown }> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function stubApi(routes: Record<string, () => Response>): void {
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const path = url.replace(/^.*\/api/, "/api").split("?")[0] ?? url;
    const route = routes[`${method} ${path}`] ?? routes[path];
    return Promise.resolve(route === undefined ? json({ error: "not stubbed" }, 404) : route());
  }) as unknown as typeof fetch;
}

const CONTROLLER = { id: "agent-controller", name: "Agent controller", url: "http://controller/health", timeout_ms: 5000, enabled: true, headers_from_env: {} };

function health(status: "ok" | "degraded" | "error", metrics: Record<string, unknown> = {}) {
  return {
    overall: status, generated_at: "2026-12-10T10:00:00Z",
    server: { status: "ok", message: "", pid: 1, bun_version: "1" },
    harnesses: [], providers: [], provider_message: null, warnings: [],
    sources: [{ id: "agent-controller", name: "Agent controller", status, checked_at: "2026-12-10T10:00:00Z", age_seconds: 0, message: `controller ${status}`, metrics }],
  };
}

beforeEach(() => { calls = []; localStorage.clear(); });

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

function renderPage(page: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider>{page}</ToastProvider></QueryClientProvider>);
}

describe("setup routes", () => {
  test("parses overview and every child screen", () => {
    expect(parseRoute("#/setup")).toEqual({ kind: "setup", screen: "overview" });
    for (const screenName of ["cluster", "models", "harnesses", "accounts", "github", "repos", "review"] as const) {
      expect(parseRoute(`#/setup/${screenName}`)).toEqual({ kind: "setup", screen: screenName });
    }
  });
});

describe("setup screens", () => {
  test("overview renders the live plan and continue action", () => {
    renderPage(<SetupOverview />);
    expect(screen.getByRole("heading", { name: "Setup" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue setup" })).toBeTruthy();
    expect(screen.getAllByText("Models").length).toBeGreaterThan(0);
  });

  test("overview cluster row says no controller is registered when no status source exists", async () => {
    stubApi({ "/api/health/sources": () => json({ items: [] }) });
    renderPage(<SetupOverview />);
    expect((await screen.findAllByText("No controller registered yet")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Controller reports ok")).toBeNull();
  });

  test("overview cluster row reads the controller status when it is registered", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [CONTROLLER] }),
      "/api/health/dashboard": () => json(health("ok")),
    });
    renderPage(<SetupOverview />);
    expect(await screen.findByText("Controller reports ok")).toBeTruthy();
  });

  test("cluster without a registered controller shows the empty state, not green checks", async () => {
    stubApi({ "/api/health/sources": () => json({ items: [] }) });
    renderPage(<ClusterPage />);
    expect(await screen.findByText("No controller registered yet")).toBeTruthy();
    expect(screen.queryByText("gVisor RuntimeClass")).toBeNull();
    expect(screen.queryByText("Demo data")).toBeNull();
  });

  test("cluster shows each check the controller reports and marks the rest not reported", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [CONTROLLER] }),
      "/api/health/dashboard": () => json(health("degraded", { minikube: "ok", runtime_class_gvisor: "ok", network_policy: "error" })),
    });
    renderPage(<ClusterPage />);
    expect(await screen.findByText("gVisor RuntimeClass")).toBeTruthy();
    expect(screen.getByText("controller reports error")).toBeTruthy();
    expect(screen.getByText("Persistent volumes").parentElement?.textContent).toContain("not reported by the controller");
  });

  test("cluster re-check refetches the status sources", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [CONTROLLER] }),
      "/api/health/dashboard": () => json(health("ok", { minikube: "ok" })),
    });
    renderPage(<ClusterPage />);
    await screen.findByText("gVisor RuntimeClass");
    calls = [];
    fireEvent.click(screen.getByRole("button", { name: "Re-check cluster" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/api/health/sources"))).toBe(true));
  });

  test("models read live provider health from the orch endpoint", async () => {
    stubApi({
      "/api/health/dashboard": () => json({
        overall: "ok", generated_at: "2026-12-10T10:00:00Z",
        server: { status: "ok", message: "", pid: 1, bun_version: "1" },
        harnesses: [], provider_message: null, sources: [], warnings: [],
        providers: [{ name: "openrouter", status: "ok", remaining_requests: 3158, request_limit: 5000, remaining_tokens: null, token_limit: null, cooldown_until: null, reset_at: null, message: "healthy" }],
      }),
    });
    renderPage(<ModelsPage />);
    expect((await screen.findAllByText("openrouter")).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("openrouter quota")).toBeTruthy();
    expect(calls.some((call) => call.url.endsWith("/api/health/dashboard"))).toBe(true);
  });

  test("harnesses read live status and start and stop a login job", async () => {
    const showModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    stubApi({
      "/api/harnesses": () => json({ probed_at: "2026-12-10T10:00:00Z", harnesses: [{ id: "codex", kind: "cli", binary: null, wired: true, description: "Codex CLI", needs: ["login"], available: false, reason: "binary not found", enabled: true }] }),
      "POST /api/harnesses/login": () => json({ id: "job-1", harness: "codex", state: "running", output: "Open the login link" }, 201),
      "GET /api/harnesses/login/job-1": () => json({ id: "job-1", harness: "codex", state: "running", output: "Open the login link" }),
      "POST /api/harnesses/login/job-1/stop": () => json({ ok: true }),
    });
    renderPage(<HarnessesSetupPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
    expect(await screen.findByText(/Open the login link/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close Log in to codex" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/api/harnesses/login/job-1/stop"))).toBe(true));
    HTMLDialogElement.prototype.showModal = showModal;
  });

  test("accounts and GitHub App show their critical data", () => {
    const accounts = renderPage(<AccountsPage />);
    expect(screen.getByText("@barnuri")).toBeTruthy();
    accounts.unmount();
    renderPage(<GithubAppPage />);
    expect(screen.getByText("Minimal (Recommended)")).toBeTruthy();
    const create = screen.getByRole("button", { name: "Create on GitHub" }) as HTMLButtonElement;
    expect(create.disabled).toBeTrue();
    expect(screen.getByText(/Configure a GitHub connector/)).toBeTruthy();
    const workflows = screen.getByRole("radiogroup", { name: "Workflows permission" });
    expect(workflows.querySelectorAll("button")).toHaveLength(1);
    const actions = screen.getByRole("radiogroup", { name: "Actions permission" });
    expect(actions.querySelectorAll("button")).toHaveLength(1);
  });

  test("repos filter all visible fields and expose all sort columns", () => {
    renderPage(<ReposPage />);
    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(6);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "private" } });
    expect(screen.getByText("barnuri/agent-sandbox")).toBeTruthy();
    expect(screen.queryByText("barnuri/llm-hub")).toBeNull();
  });

  test("repos persist a stricter public policy and sort last push by timestamp", () => {
    const first = renderPage(<ReposPage />);
    const privacy = screen.getByRole("button", { name: "Privacy for barnuri/llm-hub" });
    fireEvent.click(privacy);
    fireEvent.click(screen.getByRole("option", { name: "No-train · stricter" }));
    expect(screen.getByRole("button", { name: "Privacy for barnuri/llm-hub" }).textContent).toContain("No-train · stricter");
    first.unmount();
    renderPage(<ReposPage />);
    expect(screen.getByRole("button", { name: "Privacy for barnuri/llm-hub" }).textContent).toContain("No-train · stricter");
    fireEvent.click(screen.getByRole("columnheader", { name: /Last push/ }));
    const names = screen.getAllByRole("row").slice(1).map((row) => row.querySelector("strong")?.textContent);
    expect(names).toEqual(["barnuri/personal-notes", "barnuri/llm-hub", "barnuri/agent-sandbox", "barnuri/orch-skill"]);
  });

  test("private repos cannot be changed to all models", () => {
    renderPage(<ReposPage />);
    fireEvent.click(screen.getByRole("button", { name: "Privacy for barnuri/agent-sandbox" }));
    expect(screen.getByRole("option", { name: "All models · warning" }).getAttribute("aria-disabled")).toBe("true");
  });

  test("a saved privacy override survives a reload and is keyed per repo", () => {
    const first = renderPage(<ReposPage />);
    fireEvent.click(screen.getByRole("button", { name: "Privacy for barnuri/llm-hub" }));
    fireEvent.click(screen.getByRole("option", { name: "No-train · stricter" }));
    first.unmount();
    expect(readRepoPolicy("barnuri/llm-hub")).toBe("no-train");
    expect(readRepoPolicy("barnuri/orch-skill")).toBeUndefined();
    renderPage(<ReposPage />);
    expect(screen.getByRole("button", { name: "Privacy for barnuri/llm-hub" }).textContent).toContain("No-train · stricter");
    expect(screen.getByRole("button", { name: "Privacy for barnuri/orch-skill" }).textContent).toContain("All models");
  });

  test("a stored all-models value never loosens a private repo on reload", () => {
    persistRepoPolicy("barnuri/agent-sandbox", "all models");
    renderPage(<ReposPage />);
    expect(screen.getByRole("button", { name: "Privacy for barnuri/agent-sandbox" }).textContent).toContain("No-train");
  });

  test("review requires the dry run before launch", async () => {
    stubApi({
      "POST /api/intake": () => json({ kind: "run", id: "run-setup-1", url: "#/runs/run-setup-1", metadata: { issue: "setup-dry-run", repo: "barnuri/agent-sandbox", trace_id: "t", source: "orch-setup-review", data_policy: "no-train" } }, 201),
    });
    renderPage(<ReviewPage />);
    const start = screen.getByRole("button", { name: "Start agent" }) as HTMLButtonElement;
    expect(start.disabled).toBeTrue();
    fireEvent.click(screen.getByRole("button", { name: "Create dry-run issue" }));
    await waitFor(() => expect(screen.getByText("Run run-setup-1 created")).toBeTruthy());
    expect(start.disabled).toBeFalse();
    const intake = calls.find((call) => call.method === "POST" && call.url.endsWith("/api/intake"));
    expect(intake?.body).toMatchObject({ kind: "run", repo: "barnuri/agent-sandbox", source: "orch-setup-review", data_policy: "no-train" });
  });

  test("review keeps launch disabled when the intake request fails", async () => {
    stubApi({ "POST /api/intake": () => json({ error: "intake is disabled" }, 503) });
    renderPage(<ReviewPage />);
    fireEvent.click(screen.getByRole("button", { name: "Create dry-run issue" }));
    expect(await screen.findByText("intake is disabled")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Start agent" }) as HTMLButtonElement).disabled).toBeTrue();
  });
});
