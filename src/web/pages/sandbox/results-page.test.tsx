import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

const uninstall = installDom();
const { render, screen, cleanup, fireEvent } = await import("@testing-library/react");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { queryClient } = await import("../../api/queries");
const { ResultsPage } = await import("./ResultsPage");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("ResultsPage", () => {
  test("renders the From/To date filters as bank date inputs and reports typed values", async () => {
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/results"))
        return Promise.resolve(json(200, { items: [], next_cursor: null, counts: { pr: 0, commit: 0, closed: 0 } }));
      return Promise.resolve(json(200, {}));
    }) as typeof fetch;
    render(
      <QueryClientProvider client={queryClient}>
        <ResultsPage />
      </QueryClientProvider>,
    );
    const from = screen.getByLabelText(/From/) as HTMLInputElement;
    expect(from.getAttribute("type")).toBe("date");
    fireEvent.change(from, { target: { value: "2026-01-01" } });
    expect(from.value).toBe("2026-01-01");
  });
});
