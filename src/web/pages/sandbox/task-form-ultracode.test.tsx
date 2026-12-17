import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { TaskForm } = await import("./TaskForm");
setDefaultTimeout(15_000);

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const option = (source: string, over: Record<string, unknown> = {}) => ({ source, harness: "opencode", model: "m", kind: "free", available: true, reason: null, quota: "ready", wake_at: null, ...over });

describe("TaskForm ultracode", () => {
  test("checkbox shows the live option list and sends ultracode", async () => {
    const posts: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/capabilities")) return json({ sandbox: true });
      if (url.endsWith("/sandbox/matrix/options")) return json({ options: [option("groq"), option("cursor", { harness: "cursor", kind: "harness", available: false, quota: "unavailable", reason: "no login" })] });
      if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return json({ id: "11111111-1111-4111-8111-111111111111", issue_url: "u" }, 201); }
      if (url.includes("/sandbox/repos")) return json({ repos: [{ full_name: "barnuri/demo", visibility: "public", private: false, privacy: "any", policy_source: "visibility", allowed: true, source: "configured", accessible: true }] });
      return json({});
    }) as typeof fetch;
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><TaskForm onCreated={() => {}} /></ToastProvider></QueryClientProvider>);
    const box = await screen.findByLabelText("Ultracode (all available sources)");
    fireEvent.click(box);
    await waitFor(() => expect(screen.getByText("no login", { exact: false })).toBeTruthy());
    expect(document.querySelector(".sandbox-ultracode")?.textContent).toContain("1 of 2 sources run now");
    fireEvent.change(document.querySelector("input.sandbox-input")!, { target: { value: "QA" } });
    fireEvent.click(screen.getByText("Create task"));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toMatchObject({ ultracode: true });
    expect(posts[0]).not.toHaveProperty("issue");
  });

  test("Issue-less checkbox sends issue:false", async () => {
    const posts: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/capabilities")) return json({ sandbox: true });
      if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return json({ id: "11111111-1111-4111-8111-111111111111", issue_url: null }, 201); }
      if (url.includes("/sandbox/repos")) return json({ repos: [{ full_name: "barnuri/demo", visibility: "public", private: false, privacy: "any", policy_source: "visibility", allowed: true, source: "configured", accessible: true }] });
      return json({});
    }) as typeof fetch;
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><TaskForm onCreated={() => {}} /></ToastProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByLabelText("Issue-less (no GitHub issue in the repo)"));
    fireEvent.change(document.querySelector("input.sandbox-input")!, { target: { value: "QA" } });
    fireEvent.click(screen.getByText("Create task"));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toMatchObject({ issue: false });
  });
});
