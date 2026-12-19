import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { TaskDetail } = await import("./TaskDetail");

const realFetch = globalThis.fetch;
const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
const detail = (extra: Record<string, unknown>) => ({ id: "p", repo: "o/r", state: "running", attempts: 2, ...extra });

function mount(body: unknown) {
  globalThis.fetch = ((input: string) => Promise.resolve(String(input).includes("/tasks/p") && !String(input).includes("/events") ? json(body) : new Response("", { status: 404 }))) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider><ConfirmProvider><TaskDetail taskId="p" onClose={() => {}} embedded /></ConfirmProvider></ToastProvider></QueryClientProvider>);
}
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("attempt history", () => {
  test("renders prior attempts with state, time, source and reason", async () => {
    mount(detail({ attempt_history: [{ task_id: "a1", attempt: 1, source: "hub/free", state: "failed", started: "2026-12-19T10:00:00Z", updated: "2026-12-19T10:05:00Z", reason: "quota hit" }] }));
    const list = await screen.findByLabelText("Earlier attempts");
    expect(list.textContent).toContain("failed");
    expect(list.textContent).toContain("hub/free");
    expect(list.textContent).toContain("2026-12-19T10:05:00Z");
    expect(list.textContent).toContain("quota hit");
  });
  test("an old response without attempt_history still renders", async () => {
    mount(detail({}));
    await waitFor(() => expect(screen.getByText("Continue this task")).toBeTruthy());
    expect(screen.queryByLabelText("Earlier attempts")).toBeNull();
  });
});
