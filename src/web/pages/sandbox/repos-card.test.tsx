import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ReposCard } = await import("./ReposCard");
setDefaultTimeout(15_000);

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const repo = (full_name: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  full_name, visibility: "private", private: true, privacy: "no-train", policy_source: "visibility", allowed: false, source: null, accessible: true, ...over,
});

function serve(): { calls: string[]; state: Map<string, Record<string, unknown>> } {
  const state = new Map<string, Record<string, unknown>>([
    ["barnuri/agent-sandbox", repo("barnuri/agent-sandbox", { allowed: true, source: "configured" })],
    ["barnuri/notes", repo("barnuri/notes")],
    ["barnuri/oss", repo("barnuri/oss", { visibility: "public", private: false, privacy: "any" })],
  ]);
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.endsWith("/capabilities")) return json({ sandbox: true, sandboxInstall: true });
    if (method === "POST") {
      const name = (JSON.parse(String(init?.body)) as { repo: string }).repo;
      const next = { ...state.get(name)!, allowed: url.endsWith("/remove") ? false : true, source: url.endsWith("/remove") ? null : "added" };
      state.set(name, next);
      return json(next);
    }
    if (url.includes("/sandbox/repos/accessible")) {
      const query = new URL(url, "http://x").searchParams;
      const q = (query.get("q") ?? "").toLowerCase();
      const only = query.get("allowed") === "1";
      const repos = [...state.values()].filter((r) => String(r.full_name).includes(q) && (!only || r.allowed === true));
      return json({ repos, page: 1, per_page: 25, total: repos.length, has_more: false });
    }
    if (url.endsWith("/sandbox/repos")) return json({ repos: [] });
    return json({});
  }) as typeof fetch;
  return { calls, state };
}

const renderCard = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ReposCard github={null} /></QueryClientProvider>);

describe("ReposCard", () => {
  test("lists every reachable repository with allowed state, visibility and policy", async () => {
    serve();
    renderCard();
    await waitFor(() => expect(screen.getByText("barnuri/oss")).toBeTruthy());
    expect(document.querySelectorAll(".sbx-repo-row").length).toBe(3);
    expect(document.querySelector('[data-repo="barnuri/agent-sandbox"]')?.textContent).toContain("Allowed");
    expect(document.querySelector('[data-repo="barnuri/notes"]')?.textContent).toContain("Not allowed");
    expect(document.querySelector('[data-repo="barnuri/oss"]')?.textContent).toContain("public");
    expect(document.querySelector('[data-repo="barnuri/oss"]')?.textContent).toContain("may-train");
    expect(document.querySelector('[data-repo="barnuri/notes"]')?.textContent).toContain("no-train");
  });

  test("shows the policy warning on a row and lists the allowed may-train repos", async () => {
    const state = serve().state;
    state.set("barnuri/oss", repo("barnuri/oss", { visibility: "public", private: false, privacy: "any", allowed: true, source: "added", policy_warning: "may-train override on a public repo" }));
    state.set("barnuri/priv", repo("barnuri/priv", { allowed: true, source: "added", policy_warning: "override is ignored: private repos never use may-train" }));
    renderCard();
    await waitFor(() => expect(screen.getByText("barnuri/priv")).toBeTruthy());
    expect(document.querySelector('[data-repo="barnuri/priv"] [data-testid="policy-warning"]')?.textContent).toContain("override is ignored");
    const list = screen.getByTestId("may-train-repos");
    expect(list.textContent).toContain("barnuri/oss");
    expect(list.textContent).not.toContain("barnuri/priv");
    expect(list.textContent).not.toContain("barnuri/notes");
  });

  test("says so when no allowed repo is may-train", async () => {
    serve();
    renderCard();
    await waitFor(() => screen.getByText("barnuri/oss"));
    expect(screen.getByTestId("may-train-repos").textContent).toContain("None");
  });

  test("search sends q and the allowed-only filter sends allowed=1", async () => {
    const { calls } = serve();
    renderCard();
    await waitFor(() => screen.getByText("barnuri/oss"));
    fireEvent.change(screen.getByLabelText("Search repositories"), { target: { value: "notes" } });
    await waitFor(() => expect(calls.some((c) => c.includes("q=notes"))).toBe(true));
    fireEvent.change(screen.getByLabelText("Search repositories"), { target: { value: "" } });
    fireEvent.click(screen.getByLabelText("Allowed only"));
    await waitFor(() => expect(calls.some((c) => c.includes("allowed=1"))).toBe(true));
  });

  test("Allow posts the repo and the row flips to Allowed", async () => {
    const { calls } = serve();
    renderCard();
    await waitFor(() => screen.getByText("barnuri/notes"));
    fireEvent.click(document.querySelector('[data-repo="barnuri/notes"] button') as HTMLButtonElement);
    await waitFor(() => expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/sandbox/repos/allowed"))).toBe(true));
    await waitFor(() => expect(document.querySelector('[data-repo="barnuri/notes"]')?.textContent).toContain("Allowed"));
  });

  test("Remove posts to the remove route", async () => {
    const { calls } = serve();
    renderCard();
    await waitFor(() => screen.getByText("barnuri/agent-sandbox"));
    fireEvent.click(document.querySelector('[data-repo="barnuri/agent-sandbox"] button') as HTMLButtonElement);
    await waitFor(() => expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/sandbox/repos/allowed/remove"))).toBe(true));
  });

  test("a failed list shows an error with Retry", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => (String(input).endsWith("/capabilities") ? json({ sandbox: true, sandboxInstall: true }) : json({ error: { type: "x", message: "down" } }, 502))) as typeof fetch;
    renderCard();
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy());
  });
});
