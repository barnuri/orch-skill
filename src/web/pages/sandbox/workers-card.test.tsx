import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

const uninstall = installDom();
const { render, screen, cleanup, fireEvent } = await import("@testing-library/react");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { queryClient } = await import("../../api/queries");
const { ToastProvider } = await import("../../components/Toast");
const { WorkersCard } = await import("./WorkersCard");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("WorkersCard", () => {
  test("renders the worker limit as a bank spinbutton and reports typed values", async () => {
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/capabilities")) return Promise.resolve(json(200, { sandbox: true, sandboxInstall: false }));
      if (url.endsWith("/split/settings"))
        return Promise.resolve(json(200, { worker_limit: 4, worker_limit_mode: "manual", effective_limit: 4, threshold_tokens: 0, max_subtasks: 0, token_budget: 0 }));
      return Promise.resolve(json(200, {}));
    }) as typeof fetch;
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <WorkersCard />
        </ToastProvider>
      </QueryClientProvider>,
    );
    const input = (await screen.findByRole("spinbutton", { name: /Manual override/ })) as HTMLInputElement;
    expect(input.getAttribute("type")).toBe("number");
    fireEvent.change(input, { target: { value: "8" } });
    expect(input.value).toBe("8");
  });
});
