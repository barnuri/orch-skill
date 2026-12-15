import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { RepoScopeCard } = await import("./RepoScopeCard");
setDefaultTimeout(15_000);

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});
const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const scope = (over: Record<string, unknown> = {}) => ({
  mode: "token", effective: 2, reachable: 3, writable: 12, deny: [], allow: [], last_refresh: null, refresh_error: null,
  exclude_archived: true, exclude_forks: true, exclude_disabled: true, tasks_per_repo_per_hour: 20,
  warning: "The token can write to 12 repos.", rate: { blocked_until: null }, search: { calls: 1, not_modified: 0, rate_limited: 0, last_search: null }, ...over,
});

describe("RepoScopeCard", () => {
  test("shows the mode, count and warning, and denies a repo in one click from the preview", async () => {
    const calls: string[] = [];
    let current = scope();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/capabilities")) return json({ sandbox: true });
      if (url.endsWith("/repos/deny")) {
        current = scope({ deny: [(JSON.parse(String(init?.body)) as { repo: string }).repo], effective: 1 });
        return json(current);
      }
      if (url.includes("/repos/accessible")) {
        return json({ repos: [{ full_name: "barnuri/notes", visibility: "private", private: true, privacy: "no-train", policy_source: "visibility", allowed: true, source: "token", accessible: true, push: true }], page: 1, per_page: 25, total: 1, has_more: false });
      }
      if (url.endsWith("/repos/scope")) return json(current);
      return json({});
    }) as typeof fetch;
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RepoScopeCard /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByText("2 effective")).toBeTruthy());
    expect(screen.getByTestId("scope-warning").textContent).toContain("12 repos");
    fireEvent.click(screen.getByText("Preview effective repos"));
    await waitFor(() => expect(screen.getByLabelText("Deny barnuri/notes")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("Deny barnuri/notes"));
    await waitFor(() => expect(screen.getByLabelText("Remove barnuri/notes from the deny list")).toBeTruthy());
    expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/repos/deny"))).toBe(true);
  });
});
