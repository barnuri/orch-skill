import { afterAll, afterEach, expect, test } from "bun:test";
import { installDom } from "../test/dom";

const uninstall = installDom();
const { render, screen, fireEvent, cleanup, waitFor } = await import("@testing-library/react");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../components/Toast");
const { queryClient, dropEtags } = await import("../api/queries");
const { RemindersPage } = await import("./RemindersPage");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  dropEtags();
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("shows the inbox, posts an action and creates a reminder", async () => {
  const calls: { method: string; url: string; body: unknown }[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/reminders/inbox")) return Promise.resolve(json(200, { entries: [{ id: "s@1", schedule_id: "s", title: "Pay rent", text: "pay it", state: "open", kind: "prompt", fire_at: 1, note: null, chat_id: null, ran: false }] }));
    if (url.endsWith("/reminders/channels")) return Promise.resolve(json(200, { base_url: null, slack: null }));
    if (url.endsWith("/reminders") && method === "POST") return Promise.resolve(json(201, { id: "s2", when: "2026-12-19 09:00 Asia/Jerusalem" }));
    if (url.endsWith("/reminders")) return Promise.resolve(json(200, { reminders: [] }));
    if (url.includes("/action")) return Promise.resolve(json(200, { ok: true }));
    return Promise.resolve(json(404, { error: "no" }));
  }) as typeof fetch;
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RemindersPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await screen.findByText("Pay rent");
  fireEvent.click(screen.getByText("Do it for me"));
  await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.includes("/inbox/s%401/action") && (c.body as { action: string }).action === "do")).toBe(true));
  fireEvent.change(screen.getByLabelText("When"), { target: { value: "tomorrow" } });
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "call mom" } });
  fireEvent.click(screen.getByText("Add reminder"));
  await screen.findByText(/Set for 2026-12-19/);
});
