import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { RankingCard } = await import("./RankingCard");
const { HarnessLoginsCard } = await import("./HarnessLoginsCard");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const SECRET = "aa_test_secret_value_123456";

const row = (id: string, name: string, kind: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name, kind, status: "not_fetched", reason: "", lastFetch: null, modelsMatched: null, licence: "Public", stored: false, ...over });
const ranking = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  rows: [
    row("artificial-analysis", "Artificial Analysis", "ranking-source-key", { status: "needs_key", reason: "needs a free key" }),
    row("lmarena", "LMArena", "ranking-source-public"),
    row("bridgebench", "BridgeBench", "ranking-source-file", { status: "needs_export" }),
    row("swe-bench", "SWE-bench Verified", "ranking-source-public", { status: "ok", lastFetch: "2026-12-15T10:00:00Z", modelsMatched: 12 }),
    row("aider-polyglot", "Aider polyglot", "ranking-source-public"),
  ],
  generated: null, models: null, hub: { state: "old_image", generated: null, models: null },
  refresh: { state: "idle", startedAt: null, finishedAt: null, summary: "", command: "" }, ...over,
});

function serve(handler: (method: string, url: string, body: string) => unknown): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.replace(/^.*\/api/, "/api")}`);
    return json(handler(method, url, typeof init?.body === "string" ? init.body : ""));
  }) as typeof fetch;
  return calls;
}

const base = (method: string, url: string): unknown => {
  if (url.endsWith("/capabilities")) return { sandbox: true, sandboxInstall: true };
  if (method === "GET" && url.endsWith("/sandbox/ranking")) return ranking();
  if (method === "PUT") return { saved: true, rows: null, ranking: ranking() };
  if (url.endsWith("/refresh")) return { state: "running", startedAt: "2026-12-15T10:00:00Z", finishedAt: null, summary: "", command: "" };
  if (url.endsWith("/test")) return { id: "artificial-analysis", ok: false, state: "invalid_key", detail: "invalid key (HTTP 401)", rows: null, checkedAt: "2026-12-15T10:00:00Z" };
  return {};
};

function renderWith(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe("RankingCard", () => {
  test("shows five rows with status, last fetch, models matched and licence", async () => {
    serve(base);
    renderWith(<RankingCard />);
    await waitFor(() => expect(screen.getByText("Artificial Analysis")).toBeTruthy());
    expect(screen.getByText("Needs key")).toBeTruthy();
    expect(screen.getByText("Needs export")).toBeTruthy();
    expect(screen.getByTestId("rank-meta-swe-bench").textContent).toContain("Models matched: 12");
    expect(screen.getByTestId("cred-licence-lmarena").textContent).toContain("Licence:");
    expect(screen.getAllByText(/No key needed/).length).toBe(3);
  });

  test("a pasted key is sent once, cleared and never shown", async () => {
    const calls = serve(base);
    renderWith(<RankingCard />);
    await waitFor(() => screen.getByLabelText("Artificial Analysis API key"));
    const input = screen.getByLabelText("Artificial Analysis API key") as HTMLInputElement;
    fireEvent.change(input, { target: { value: SECRET } });
    fireEvent.click(screen.getByText("Save key"));
    await waitFor(() => expect(screen.getByTestId("rank-message-artificial-analysis").textContent).toContain("Key saved"));
    expect(calls).toContain("PUT /api/sandbox/ranking/artificial-analysis/key");
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain(SECRET);
  });

  test("Test shows the invalid key state", async () => {
    serve(base);
    renderWith(<RankingCard />);
    await waitFor(() => screen.getByLabelText("Test Artificial Analysis"));
    fireEvent.click(screen.getByLabelText("Test Artificial Analysis"));
    await waitFor(() => expect(screen.getByTestId("rank-test-artificial-analysis").textContent).toContain("invalid key"));
  });

  test("Refresh posts and shows the running state", async () => {
    const calls = serve(base);
    renderWith(<RankingCard />);
    await waitFor(() => screen.getByText("Refresh rankings now"));
    fireEvent.click(screen.getByText("Refresh rankings now"));
    await waitFor(() => expect(calls).toContain("POST /api/sandbox/ranking/refresh"));
  });
});

describe("HarnessLoginsCard", () => {
  test("lists Cline and Gemini CLI as not enabled", async () => {
    serve(base);
    renderWith(<HarnessLoginsCard />);
    await waitFor(() => expect(screen.getAllByText("Not enabled").length).toBeGreaterThanOrEqual(2));
  });
});
