import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { canonicalSandboxHash, parseRoute } = await import("../../router/route");
const { AccountsPage } = await import("./AccountsPage");
const { ClusterPage } = await import("./ClusterPage");
const { GithubAppPage } = await import("./GithubAppPage");
const { HarnessesSandboxPage } = await import("./HarnessesSandboxPage");
const { ModelsPage } = await import("./ModelsPage");
const { ReposPage } = await import("./ReposPage");
const { ReviewPage } = await import("./ReviewPage");
const { SandboxOverview } = await import("./SandboxOverview");
const { persistRepoPolicy, readRepoPolicy } = await import("./sandbox-state");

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

const DISPATCHER = {
  id: "agent-dispatcher",
  name: "Agent dispatcher",
  url: "http://dispatcher/health",
  timeout_ms: 5000,
  enabled: true,
  headers_from_env: {},
};

function health(status: "ok" | "degraded" | "error", metrics: Record<string, unknown> = {}) {
  return {
    overall: status,
    generated_at: "2026-12-10T10:00:00Z",
    server: { status: "ok", message: "", pid: 1, bun_version: "1" },
    harnesses: [],
    providers: [],
    provider_message: null,
    warnings: [],
    sources: [
      {
        id: "agent-dispatcher",
        name: "Agent dispatcher",
        status,
        checked_at: "2026-12-10T10:00:00Z",
        age_seconds: 0,
        message: `dispatcher ${status}`,
        metrics,
      },
    ],
  };
}

const GITHUB_APP = {
  configured: true,
  id: 8,
  slug: "orch-agent",
  name: "orch-agent",
  html_url: "https://github.test/apps/orch-agent",
  has_user_token: true,
  manifest: {
    name: "orch-agent",
    public: false,
    default_permissions: {
      contents: "write",
      pull_requests: "write",
      issues: "write",
      checks: "read",
      metadata: "read",
    },
  },
};
const GITHUB_REPOS = {
  installation_id: 12,
  available: [
    {
      id: 1,
      name: "orch-skill",
      full_name: "barnuri/orch-skill",
      visibility: "public",
      default_branch: "master",
      updated_at: "2026-12-10T17:23:00Z",
      ruleset: "active",
      selected: true,
    },
    {
      id: 2,
      name: "agent-sandbox",
      full_name: "barnuri/agent-sandbox",
      visibility: "private",
      default_branch: "master",
      updated_at: "2026-12-10T17:15:00Z",
      ruleset: "missing",
      selected: true,
    },
    {
      id: 3,
      name: "llm-hub",
      full_name: "barnuri/llm-hub",
      visibility: "public",
      default_branch: "master",
      updated_at: "2026-12-10T16:59:00Z",
      ruleset: "active",
      selected: true,
    },
    {
      id: 4,
      name: "personal-notes",
      full_name: "barnuri/personal-notes",
      visibility: "private",
      default_branch: "main",
      updated_at: "2026-12-07T12:00:00Z",
      ruleset: "unavailable",
      selected: false,
    },
  ],
  selected: [],
};

function stubGitHub(): void {
  stubApi({
    "/api/github/app": () => json(GITHUB_APP),
    "/api/github/token/validate": () =>
      json({
        valid: true,
        account: "barnuri",
        repositories: ["barnuri/orch-skill"],
        permissions: [{ name: "Contents", access: "write" }],
        extra_permissions: [],
        warnings: [],
        checked_at: "2026-12-11T00:00:00.000Z",
      }),
    "/api/github/installations": () =>
      json({
        items: [
          {
            id: 12,
            account: "barnuri",
            account_type: "User",
            repository_selection: "selected",
            permissions: { contents: "write" },
          },
        ],
      }),
    "/api/github/installations/12/repositories": () => json(GITHUB_REPOS),
    "PUT /api/github/installations/12/repositories/4": () => json({ ok: true }),
    "DELETE /api/github/installations/12/repositories/4": () => json({ ok: true }),
    "POST /api/github/rulesets/plan": () =>
      json({
        owner: "barnuri",
        repo: "agent-sandbox",
        can_apply_as_app: false,
        ruleset: {},
        commands: [{ label: "create", command: "ghx api repos/barnuri/agent-sandbox/rulesets" }],
      }),
  });
}

beforeEach(() => {
  calls = [];
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

function renderPage(page: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{page}</ToastProvider>
    </QueryClientProvider>,
  );
}

describe("sandbox routes", () => {
  test("parses overview and every child screen", () => {
    expect(parseRoute("#/sandbox")).toEqual({ kind: "sandbox", screen: "overview" });
    for (const screenName of ["cluster", "models", "harnesses", "accounts", "github", "repos", "review"] as const) {
      expect(parseRoute(`#/sandbox/${screenName}`)).toEqual({ kind: "sandbox", screen: screenName });
    }
  });

  test("redirects legacy setup hashes without changing the screen", () => {
    expect(canonicalSandboxHash("#/setup")).toBe("#/sandbox");
    expect(canonicalSandboxHash("#/setup/github")).toBe("#/sandbox/github");
    expect(parseRoute("#/setup")).toEqual({ kind: "sandbox", screen: "overview" });
    expect(parseRoute("#/setup/github")).toEqual({ kind: "sandbox", screen: "github" });
  });
});

describe("sandbox screens", () => {
  test("overview renders the live plan and continue action", () => {
    renderPage(<SandboxOverview />);
    expect(screen.getByRole("heading", { name: "Sandbox" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue sandbox" })).toBeTruthy();
    expect(screen.getAllByText("Models").length).toBeGreaterThan(0);
  });

  test("overview cluster row says no dispatcher is registered when no status source exists", async () => {
    stubApi({ "/api/health/sources": () => json({ items: [] }) });
    renderPage(<SandboxOverview />);
    expect((await screen.findAllByText("No dispatcher registered yet")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Dispatcher reports ok")).toBeNull();
  });

  test("overview cluster row reads the dispatcher status when it is registered", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [DISPATCHER] }),
      "/api/health/dashboard": () => json(health("ok")),
    });
    renderPage(<SandboxOverview />);
    expect(await screen.findByText("Dispatcher reports ok")).toBeTruthy();
  });

  test("overview still reads a source registered under the pre-rename id", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [{ ...DISPATCHER, id: "agent-controller" }] }),
      "/api/health/dashboard": () =>
        json({
          ...health("ok"),
          sources: [{ ...health("ok").sources[0], id: "agent-controller" }],
        }),
    });
    renderPage(<SandboxOverview />);
    expect(await screen.findByText("Dispatcher reports ok")).toBeTruthy();
  });

  test("cluster without a registered dispatcher shows the empty state, not green checks", async () => {
    stubApi({ "/api/health/sources": () => json({ items: [] }) });
    renderPage(<ClusterPage />);
    expect(await screen.findByText("No dispatcher registered yet")).toBeTruthy();
    expect(screen.queryByText("gVisor RuntimeClass")).toBeNull();
    expect(screen.queryByText("Demo data")).toBeNull();
  });

  test("cluster shows each check the dispatcher reports and marks the rest not reported", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [DISPATCHER] }),
      "/api/health/dashboard": () =>
        json(health("degraded", { minikube: "ok", runtime_class_gvisor: "ok", network_policy: "error" })),
    });
    renderPage(<ClusterPage />);
    expect(await screen.findByText("gVisor RuntimeClass")).toBeTruthy();
    expect(screen.getByText("dispatcher reports error")).toBeTruthy();
    expect(screen.getByText("Persistent volumes").parentElement?.textContent).toContain(
      "not reported by the dispatcher",
    );
  });

  test("cluster re-check refetches the status sources", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [DISPATCHER] }),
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
      "/api/health/dashboard": () =>
        json({
          overall: "ok",
          generated_at: "2026-12-10T10:00:00Z",
          server: { status: "ok", message: "", pid: 1, bun_version: "1" },
          harnesses: [],
          provider_message: null,
          sources: [],
          warnings: [],
          providers: [
            {
              name: "openrouter",
              status: "ok",
              remaining_requests: 3158,
              request_limit: 5000,
              remaining_tokens: null,
              token_limit: null,
              cooldown_until: null,
              reset_at: null,
              message: "healthy",
            },
          ],
        }),
    });
    renderPage(<ModelsPage />);
    expect((await screen.findAllByText("openrouter")).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("openrouter quota")).toBeTruthy();
    expect(calls.some((call) => call.url.endsWith("/api/health/dashboard"))).toBe(true);
  });

  test("harnesses read live status and start and stop a login job", async () => {
    const showModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function show() {
      this.open = true;
    };
    stubApi({
      "/api/harnesses": () =>
        json({
          probed_at: "2026-12-10T10:00:00Z",
          harnesses: [
            {
              id: "codex",
              kind: "cli",
              binary: null,
              wired: true,
              description: "Codex CLI",
              needs: ["login"],
              available: false,
              reason: "binary not found",
              enabled: true,
            },
          ],
        }),
      "POST /api/harnesses/login": () =>
        json({ id: "job-1", harness: "codex", state: "running", output: "Open the login link" }, 201),
      "GET /api/harnesses/login/job-1": () =>
        json({ id: "job-1", harness: "codex", state: "running", output: "Open the login link" }),
      "POST /api/harnesses/login/job-1/stop": () => json({ ok: true }),
    });
    renderPage(<HarnessesSandboxPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
    expect(await screen.findByText(/Open the login link/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close Log in to codex" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/api/harnesses/login/job-1/stop"))).toBe(true));
    HTMLDialogElement.prototype.showModal = showModal;
  });

  test("accounts show their critical data and GitHub access is token-first", async () => {
    const accounts = renderPage(<AccountsPage />);
    expect(screen.getByText("@barnuri")).toBeTruthy();
    accounts.unmount();
    stubGitHub();
    renderPage(<GithubAppPage />);
    expect(await screen.findByRole("heading", { name: "Create a fine-grained token" })).toBeTruthy();
    expect(screen.getByLabelText("Fine-grained personal access token")).toBeTruthy();
    expect(screen.getByText("Advanced: GitHub App mode")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Fine-grained personal access token"), {
      target: { value: "secret-token" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate token" }));
    expect(await screen.findByText("Valid")).toBeTruthy();
    expect(
      calls.some(
        (call) => call.method === "POST" && (call.body as { token?: string } | undefined)?.token === "secret-token",
      ),
    ).toBe(true);
  });

  test("GitHub App empty state starts the manifest flow", async () => {
    stubApi({
      "/api/github/app": () =>
        json({
          ...GITHUB_APP,
          configured: false,
          id: null,
          slug: null,
          name: null,
          html_url: null,
          has_user_token: false,
        }),
      "POST /api/github/app/manifest": () =>
        json({
          url: "https://github.test/manifest",
          manifest: {},
          callback_url: "http://localhost/api/github/app/callback",
        }),
    });
    const open = window.open;
    window.open = (() => null) as typeof window.open;
    renderPage(<GithubAppPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Advanced: GitHub App mode" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create GitHub App" }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/api/github/app/manifest"))).toBe(true),
    );
    window.open = open;
  });

  test("repos filter all live fields and expose all sort columns", async () => {
    stubGitHub();
    renderPage(<ReposPage />);
    expect(await screen.findAllByRole("columnheader")).toHaveLength(6);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "private" } });
    expect(screen.getByText("barnuri/agent-sandbox")).toBeTruthy();
    expect(screen.queryByText("barnuri/llm-hub")).toBeNull();
  });

  test("repos persist a stricter public policy and sort last push by timestamp", async () => {
    stubGitHub();
    const first = renderPage(<ReposPage />);
    const privacy = await screen.findByRole("button", { name: "Privacy for barnuri/llm-hub" });
    fireEvent.click(privacy);
    fireEvent.click(screen.getByRole("option", { name: "No-train · stricter" }));
    expect(screen.getByRole("button", { name: "Privacy for barnuri/llm-hub" }).textContent).toContain(
      "No-train · stricter",
    );
    first.unmount();
    stubGitHub();
    renderPage(<ReposPage />);
    expect((await screen.findByRole("button", { name: "Privacy for barnuri/llm-hub" })).textContent).toContain(
      "No-train · stricter",
    );
    fireEvent.click(screen.getByRole("columnheader", { name: /Last push/ }));
    const names = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("strong")?.textContent);
    expect(names).toEqual(["barnuri/personal-notes", "barnuri/llm-hub", "barnuri/agent-sandbox", "barnuri/orch-skill"]);
  });

  test("private repos cannot be changed to all models", async () => {
    stubGitHub();
    renderPage(<ReposPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Privacy for barnuri/agent-sandbox" }));
    expect(screen.getByRole("option", { name: "All models · warning" }).getAttribute("aria-disabled")).toBe("true");
  });

  test("a saved privacy override survives a reload and is keyed per repo", async () => {
    stubGitHub();
    const first = renderPage(<ReposPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Privacy for barnuri/llm-hub" }));
    fireEvent.click(screen.getByRole("option", { name: "No-train · stricter" }));
    first.unmount();
    expect(readRepoPolicy("barnuri/llm-hub")).toBe("no-train");
    expect(readRepoPolicy("barnuri/orch-skill")).toBeUndefined();
    stubGitHub();
    renderPage(<ReposPage />);
    expect((await screen.findByRole("button", { name: "Privacy for barnuri/llm-hub" })).textContent).toContain(
      "No-train · stricter",
    );
    expect(screen.getByRole("button", { name: "Privacy for barnuri/orch-skill" }).textContent).toContain("All models");
  });

  test("a stored all-models value never loosens a private repo on reload", async () => {
    persistRepoPolicy("barnuri/agent-sandbox", "all models");
    stubGitHub();
    renderPage(<ReposPage />);
    expect((await screen.findByRole("button", { name: "Privacy for barnuri/agent-sandbox" })).textContent).toContain(
      "No-train",
    );
  });

  test("repos mutate installation selection and generate command-only ruleset plans", async () => {
    stubGitHub();
    renderPage(<ReposPage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select barnuri/personal-notes" }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.method === "PUT" && call.url.endsWith("/api/github/installations/12/repositories/4")),
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Generate ruleset plans" }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/api/github/rulesets/plan"))).toBe(true),
    );
    expect(await screen.findByText("The GitHub App cannot apply repository rules.")).toBeTruthy();
  });

  test("review shows dispatcher runtime, PAT, updater, alerts and service state", async () => {
    stubApi({
      "/api/health/sources": () => json({ items: [DISPATCHER] }),
      "/api/health/dashboard": () =>
        json(
          health("ok", {
            queue: { queued: 2 },
            workers: 1,
            pull_requests: [{ taskId: "1", number: 7 }],
            image: "sha-abc",
            updater: { state: "idle" },
            alerts: [],
            pat_valid: true,
            services: { dispatcher: "ok" },
          }),
        ),
    });
    renderPage(<ReviewPage />);
    for (const label of ["Queue", "Workers", "Pull requests", "Image", "Updater", "Alerts", "PAT", "Services"]) {
      expect(await screen.findByText(label)).toBeTruthy();
    }
    expect(screen.getByText("valid")).toBeTruthy();
  });

  test("review requires the dry run before launch", async () => {
    stubApi({
      "POST /api/intake": () =>
        json(
          {
            kind: "run",
            id: "run-sandbox-1",
            url: "#/runs/run-sandbox-1",
            metadata: {
              issue: "sandbox-dry-run",
              repo: "barnuri/agent-sandbox",
              trace_id: "t",
              source: "orch-sandbox-review",
              data_policy: "no-train",
            },
          },
          201,
        ),
    });
    renderPage(<ReviewPage />);
    const start = screen.getByRole("button", { name: "Start agent" }) as HTMLButtonElement;
    expect(start.disabled).toBeTrue();
    fireEvent.click(screen.getByRole("button", { name: "Create dry-run issue" }));
    await waitFor(() => expect(screen.getByText("Run run-sandbox-1 created")).toBeTruthy());
    expect(start.disabled).toBeFalse();
    const intake = calls.find((call) => call.method === "POST" && call.url.endsWith("/api/intake"));
    expect(intake?.body).toMatchObject({
      kind: "run",
      repo: "barnuri/agent-sandbox",
      source: "orch-sandbox-review",
      data_policy: "no-train",
    });
  });

  test("review keeps launch disabled when the intake request fails", async () => {
    stubApi({ "POST /api/intake": () => json({ error: "intake is disabled" }, 503) });
    renderPage(<ReviewPage />);
    fireEvent.click(screen.getByRole("button", { name: "Create dry-run issue" }));
    expect(await screen.findByText("intake is disabled")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Start agent" }) as HTMLButtonElement).disabled).toBeTrue();
  });
});
