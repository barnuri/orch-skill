import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

const uninstall = installDom();
const { render, screen, cleanup, fireEvent } = await import("@testing-library/react");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { hostQueryKey } = await import("../../api/hosts");
const { keys, queryClient } = await import("../../api/queries");
const { ToastProvider } = await import("../../components/Toast");
const { WorkersCard } = await import("./WorkersCard");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

describe("WorkersCard", () => {
  test("the manual worker limit enables Save only for a valid change", async () => {
    const fixture = await Bun.file(new URL("../../../server/sandbox/contract/split-settings.json", import.meta.url)).text();
    queryClient.setQueryData([`${hostQueryKey()}:${keys.capabilities}`], { sandbox: true, sandboxInstall: false });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (!String(input).endsWith("/split/settings")) return new Response(null, { status: 404 });
      return new Response(fixture, { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <WorkersCard />
        </ToastProvider>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("spinbutton", { name: /Manual override/ });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "13" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "8" } });
    expect(save.disabled).toBe(false);
  });
});
