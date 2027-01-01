import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, render, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { SetupItemsCard, linkedItem } = await import("./SetupItemsCard");
const { SETUP_ITEMS } = await import("../../../shared/setup-items");

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("Owner items card", () => {
  test("renders one card per setup item with status, an action and what it unlocks, never a value", async () => {
    globalThis.fetch = ((input: string) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path.endsWith("/sandbox/setup-items")) return Promise.resolve(new Response(JSON.stringify({ items: SETUP_ITEMS.map((i) => ({ id: i.id, status: i.id === "zai" ? "ok" : "missing", detail: "d", checked_at: "t" })) }), { headers: { "content-type": "application/json" } }));
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) as unknown as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SetupItemsCard /></QueryClientProvider>);
    await waitFor(() => expect(document.querySelector("[data-setup-item=zai]")?.getAttribute("data-status")).toBe("ok"));
    for (const id of ["zai", "nvidia", "artificial-analysis", "jules", "kiro", "devin", "cursor", "copilot", "cline", "minikube", "pc-sandbox"]) {
      const row = document.querySelector(`[data-setup-item=${id}]`);
      expect(row).not.toBeNull();
      expect(row!.textContent).toContain("Unlocks:");
      expect(row!.querySelector("button, code")).not.toBeNull();
    }
    expect(document.querySelector("[data-setup-item=nvidia]")!.getAttribute("data-status")).toBe("missing");
    expect((document.querySelector("[data-setup-item=nvidia] input") as HTMLInputElement).type).toBe("password");
  });

  test("shows Get key, a needs-you OTP box, and sends the answer", async () => {
    const posts: { path: string; body: string }[] = [];
    const run = { id: "openrouter-x1", provider: "openrouter", status: "needs-you", step: "waiting: otp", need: { kind: "otp", prompt: "Enter the GitHub 2-step code.", input: true }, saved: null, error: null, started_at: "t", updated_at: "t" };
    globalThis.fetch = ((input: string, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      const json = (v: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } }));
      if (init?.method === "POST") { posts.push({ path, body: String(init.body) }); return json({ ok: true }); }
      if (path.endsWith("/sandbox/setup-items")) return json({ items: SETUP_ITEMS.map((i) => ({ id: i.id, status: "missing", detail: "d", checked_at: "t" })) });
      if (path.endsWith("/sandbox/setup-items/runs")) return json({ runs: [run], accounts: ["github"], auto: false });
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) as unknown as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SetupItemsCard /></QueryClientProvider>);
    await waitFor(() => expect(document.querySelector("[data-testid=cred-run-openrouter]")?.getAttribute("data-run-status")).toBe("needs-you"));
    expect(document.querySelector("[data-testid=cred-agent-bar]")!.textContent).toContain("GitHub stored");
    const buttons = [...document.querySelectorAll("[data-setup-item=zai] button")].map((b) => b.textContent);
    expect(buttons).toContain("Get key");
    expect([...document.querySelectorAll("[data-setup-item=kiro] button")].map((b) => b.textContent)).toContain("Sign in with agent");
    expect(document.querySelector("[data-setup-item=minikube]")!.textContent).not.toContain("Get key");
    const box = document.querySelector("[data-testid=cred-run-openrouter] input") as HTMLInputElement;
    expect(box.type).toBe("password");
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(box, { target: { value: "123456" } });
    fireEvent.click([...document.querySelectorAll("[data-testid=cred-run-openrouter] button")].find((b) => b.textContent === "Submit")!);
    await waitFor(() => expect(posts.some((p) => p.path.endsWith("/runs/openrouter-x1/answer") && p.body.includes("123456"))).toBeTrue());
  });

  test("Dismiss all dismisses only the waiting rows of owner items", async () => {
    const posts: string[] = [];
    const row = (id: string) => ({ id, kind: "credential", title: id, repo: null, detail: null, updated: "2026-12-16T10:00:00.000Z", task_id: null, link: { kind: "setup", ref: "logins", url: null }, action: { kind: "setup", label: "Open", endpoint: null }, secondary: null, checks: null, auto_merge: null, eta: null, informational: false });
    globalThis.fetch = ((input: string, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "").split("?")[0]!;
      const json = (v: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } }));
      if (init?.method === "POST") { posts.push(String(init.body)); return json(JSON.parse(String(init.body))); }
      if (path.endsWith("/sandbox/waiting")) return json({ generated_at: "2026-12-16T10:00:00.000Z", count: 2, counts: { pull_request: 0, failed: 0, input: 0, credential: 2, policy: 0, quota: 0 }, rows: [row("credential:login:devin"), row("credential:key:other:1")], hidden: { test_repo_items: 0 } });
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) as unknown as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SetupItemsCard /></QueryClientProvider>);
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.click(document.querySelector('[aria-label="Dismiss all owner items"]')!);
    await waitFor(() => expect(posts).toEqual(['{"ids":["credential:login:devin"],"not_wanted":true}']));
  });

  test("reads the item deep link", () => {
    expect(linkedItem("#/sandbox/setup/items?item=nvidia")).toBe("nvidia");
    expect(linkedItem("#/sandbox/setup/items")).toBeNull();
  });
});
