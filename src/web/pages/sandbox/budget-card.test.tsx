import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, render, screen, configure } = await import("@testing-library/react");
configure({ asyncUtilTimeout: 10_000 });
setDefaultTimeout(15_000);
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { BudgetCard } = await import("./BudgetCard");
const { resetsIn, usedFraction, usedCaption } = await import("./budget-view");
const { selectHost, LOCAL_HOST } = await import("../../api/hosts");

const started: string[] = [];
const realFetch = globalThis.fetch;
const fixture = JSON.parse(readFileSync(join(import.meta.dir, "../../../server/sandbox/contract/budget.json"), "utf8")) as { sources: Array<{ label: string }> };
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => {
  selectHost(LOCAL_HOST);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/capabilities")) return json({ sandbox: true, sandboxInstall: true });
    if (url.includes("/sandbox/budget")) return json(fixture);
    if (url.includes("/sandbox/source-tests/") && init?.method === "POST") { started.push(decodeURIComponent(url.split("/sandbox/source-tests/")[1] ?? "")); return json({ provider: "native:big-pickle", model: "big-pickle", status: "running", at: "2026-12-14T00:00:00Z", seconds: null, prUrl: null, message: "" }); }
    if (url.includes("/sandbox/source-tests")) return json({ "native:big-pickle": { provider: "native:big-pickle", model: "big-pickle", status: "pr_opened", at: "2026-12-14T00:00:00Z", seconds: 90, prUrl: "https://github.com/barnuri/agent-sandbox-scratch/pull/9", message: "" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("usedCaption", () => {
  const base = { window: "day", metric: "requests", limit: null, resets_at: null, exact: false } as const;
  test("says none recorded at zero", () => expect(usedCaption({ ...base, used: 0 })).toBe("none recorded"));
  test("names where the count starts", () => expect(usedCaption({ ...base, used: 4, since: Date.UTC(2026, 11, 15) })).toMatch(/^4 since /));
  test("without a start it only says recorded", () => expect(usedCaption({ ...base, used: 4 })).toBe("4 recorded"));
});

describe("BudgetCard", () => {
  test("renders one row per source from the real handler output", async () => {
    render(<QueryClientProvider client={new QueryClient()}><BudgetCard /></QueryClientProvider>);
    await screen.findByRole("table", { name: "Sources" });
    expect(screen.getAllByRole("row")).toHaveLength(fixture.sources.length);
    expect(screen.getByText("Chain order")).toBeTruthy();
  });
  test("a native source row shows its last task test and starts a new one", async () => {
    const { fireEvent } = await import("@testing-library/react");
    render(<QueryClientProvider client={new QueryClient()}><BudgetCard /></QueryClientProvider>);
    const line = await screen.findByTestId("src-test-native:big-pickle");
    await screen.findByText(/PR opened in 90 s/);
    expect(line.textContent).toContain("Task test");
    fireEvent.click(screen.getByRole("button", { name: /Run task test for/ }));
    await new Promise((done) => setTimeout(done, 50));
    expect(started).toEqual(["native:big-pickle"]);
  });
  test("resetsIn and usedFraction", () => {
    expect(resetsIn(null, 0)).toBe("unknown");
    expect(resetsIn(7_500_000, 0)).toBe("in 2h 5m");
    expect(resetsIn(0, 10)).toBe("now");
    expect(usedFraction({ window: "day", metric: "requests", used: 5, limit: 10, resets_at: null, exact: true })).toBe(0.5);
    expect(usedFraction({ window: "day", metric: "requests", used: 5, limit: null, resets_at: null, exact: false })).toBeNull();
  });
});
