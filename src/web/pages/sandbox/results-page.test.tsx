import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

const uninstall = installDom();
const { render, screen, cleanup, fireEvent } = await import("@testing-library/react");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { queryClient } = await import("../../api/queries");
const { ResultsPage } = await import("./ResultsPage");

const originalUrl = window.location.href;
const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  window.history.replaceState(null, "", originalUrl);
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

describe("ResultsPage", () => {
  test("both date filters reach the results request and clearing From removes it", async () => {
    const fixture = await Bun.file(new URL("../../../server/sandbox/contract/results-prs.json", import.meta.url)).text();
    const requests: URLSearchParams[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), window.location.href);
      if (!url.pathname.endsWith("/results")) return new Response(null, { status: 404 });
      requests.push(url.searchParams);
      return new Response(fixture, { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    render(
      <QueryClientProvider client={queryClient}>
        <ResultsPage />
      </QueryClientProvider>,
    );
    await screen.findByText("Add the thing");
    const from = screen.getByLabelText<HTMLInputElement>("From");
    const to = screen.getByLabelText<HTMLInputElement>("To");
    expect(from.type).toBe("date");
    expect(to.type).toBe("date");
    fireEvent.change(from, { target: { value: "2026-12-01" } });
    fireEvent.change(to, { target: { value: "2026-12-15" } });
    expect(requests.at(-1)?.get("from")).toBe("2026-12-01");
    expect(requests.at(-1)?.get("to")).toBe("2026-12-15");
    fireEvent.change(from, { target: { value: "" } });
    expect(requests.at(-1)?.has("from")).toBe(false);
    expect(requests.at(-1)?.get("to")).toBe("2026-12-15");
  });
});
