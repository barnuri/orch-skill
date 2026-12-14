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
const { resetsIn, usedFraction } = await import("./budget-view");
const { selectHost, LOCAL_HOST } = await import("../../api/hosts");

const realFetch = globalThis.fetch;
const fixture = JSON.parse(readFileSync(join(import.meta.dir, "../../../server/sandbox/contract/budget.json"), "utf8")) as { sources: Array<{ label: string }> };
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => {
  selectHost(LOCAL_HOST);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/capabilities")) return json({ sandbox: true, sandboxInstall: true });
    if (url.includes("/sandbox/budget")) return json(fixture);
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("BudgetCard", () => {
  test("renders one row per source from the real handler output", async () => {
    render(<QueryClientProvider client={new QueryClient()}><BudgetCard /></QueryClientProvider>);
    await screen.findByRole("table", { name: "Sources" });
    expect(screen.getAllByRole("row")).toHaveLength(fixture.sources.length);
    expect(screen.getByText("Chain order")).toBeTruthy();
  });
  test("resetsIn and usedFraction", () => {
    expect(resetsIn(null, 0)).toBe("unknown");
    expect(resetsIn(7_500_000, 0)).toBe("in 2h 5m");
    expect(resetsIn(0, 10)).toBe("now");
    expect(usedFraction({ window: "day", metric: "requests", used: 5, limit: 10, resets_at: null, exact: true })).toBe(0.5);
    expect(usedFraction({ window: "day", metric: "requests", used: 5, limit: null, resets_at: null, exact: false })).toBeNull();
  });
});
