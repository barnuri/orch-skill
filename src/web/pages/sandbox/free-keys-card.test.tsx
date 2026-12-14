import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { FreeKeysCard } = await import("./FreeKeysCard");
const { FREE_KEY_PROVIDERS } = await import("../../../shared/free-key-providers");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const SECRET = "gsk_test_secret_value_123456";

function row(provider: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const meta = FREE_KEY_PROVIDERS.find((p) => p.id === provider);
  return {
    provider, name: meta?.name ?? provider, dataPolicy: provider === "mistral" ? "may-train" : "no-train",
    state: provider === "kilo" ? "ready" : "no_key", needsKey: provider !== "kilo", needsAccountId: provider === "cloudflare",
    keySaved: false, keys: [], models: null, coolingSeconds: null, note: "", ...over,
  };
}

function keys(over: Record<string, Record<string, unknown>> = {}): Record<string, unknown> {
  return { hub: "ready", rows: FREE_KEY_PROVIDERS.map((p) => row(p.id, over[p.id])) };
}

function serve(handler: (method: string, url: string, body: string) => unknown): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.replace(/^.*\/api/, "/api")}`);
    return json(handler(method, url, typeof init?.body === "string" ? init.body : ""));
  }) as typeof fetch;
  return calls;
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><FreeKeysCard /></QueryClientProvider>);
}

const base = (method: string, url: string, body: string): unknown => {
  if (url.endsWith("/capabilities")) return { sandbox: true, sandboxInstall: true };
  if (method === "PUT" || method === "DELETE" || method === "PATCH") return { file: true, secret: true, restarted: true, error: "", keys: keys() };
  if (url.endsWith("/sandbox/free-keys")) return keys();
  void body;
  return {};
};

describe("FreeKeysCard", () => {
  test("shows one row per provider with policy and state chips", async () => {
    serve(base);
    renderCard();
    await waitFor(() => expect(screen.getByText("Groq")).toBeTruthy());
    for (const p of FREE_KEY_PROVIDERS) expect(screen.getByText(p.name)).toBeTruthy();
    expect(document.querySelectorAll(".sbx-fk-row").length).toBe(FREE_KEY_PROVIDERS.length);
    expect(document.querySelectorAll(".sbx-fk-logo img").length).toBe(FREE_KEY_PROVIDERS.length);
    expect(screen.getAllByText("No key").length).toBeGreaterThan(0);
    expect(screen.getAllByText("may-train").length).toBe(1);
  });

  test("kilo has no paste box and cloudflare asks for the account id", async () => {
    serve(base);
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    expect(document.querySelector('[data-provider="kilo"] input')).toBeNull();
    expect(document.querySelector('[data-provider="cloudflare"] #fk-account-cloudflare')).not.toBeNull();
  });

  test("save sends a PUT, clears the box and never shows the key", async () => {
    const calls = serve(base);
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    const input = document.querySelector("#fk-key-groq") as HTMLInputElement;
    fireEvent.change(input, { target: { value: SECRET } });
    fireEvent.click(document.querySelector('[data-provider="groq"] button.btn-primary, [data-provider="groq"] .sbx-fk-actions button') as HTMLButtonElement);
    await waitFor(() => expect(calls.some((c) => c.startsWith("PUT") && c.endsWith("/sandbox/free-keys/groq"))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("fk-message-groq").textContent).toContain("Key saved"));
    expect((document.querySelector("#fk-key-groq") as HTMLInputElement).value).toBe("");
    expect(document.body.innerHTML.includes(SECRET)).toBe(false);
  });

  const GROQ_KEYS = [
    { slot: 1, last4: "aaaa", state: "ready", coolingSeconds: null },
    { slot: 2, last4: "bbbb", state: "cooling", coolingSeconds: 42 },
    { slot: 3, last4: "cccc", state: "invalid", coolingSeconds: null },
    { slot: 4, last4: "dddd", state: "disabled", coolingSeconds: null },
  ];
  const withKeys = (method: string, url: string, body: string): unknown => {
    const current = keys({ groq: { keySaved: true, keys: GROQ_KEYS, state: "ready" } });
    if (method === "GET" && url.endsWith("/sandbox/free-keys")) return current;
    return method === "DELETE" || method === "PATCH" ? { file: true, secret: true, restarted: true, error: "", keys: current } : base(method, url, body);
  };

  test("lists every saved key with its last 4 and its own state", async () => {
    serve(withKeys);
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    const items = [...document.querySelectorAll('[data-provider="groq"] .sbx-fk-key')];
    expect(items.map((item) => item.getAttribute("data-slot"))).toEqual(["1", "2", "3", "4"]);
    const text = items.map((item) => item.textContent ?? "");
    expect(text[0]).toContain("…aaaa");
    expect(text[0]).toContain("Ready");
    expect(text[1]).toContain("Cooling 42s");
    expect(text[2]).toContain("Invalid");
    expect(text[3]).toContain("Disabled");
    expect(text[3]).toContain("Enable");
    expect(document.querySelector('[data-provider="groq"] .sbx-fk-chips')?.textContent).toContain("4 keys saved");
  });

  test("Remove sends DELETE for that slot", async () => {
    const calls = serve(withKeys);
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    const buttons = (slot: number): HTMLButtonElement[] => [...document.querySelectorAll(`[data-provider="groq"] [data-slot="${slot}"] button`)] as HTMLButtonElement[];
    fireEvent.click(buttons(2).find((button) => button.textContent === "Remove") as HTMLButtonElement);
    await waitFor(() => expect(calls).toContain("DELETE /api/sandbox/free-keys/groq/2"));
  });

  test("Disable sends PATCH with disabled true, Enable sends false", async () => {
    const bodies: string[] = [];
    const calls = serve((method, url, body) => { if (method === "PATCH") bodies.push(body); return withKeys(method, url, body); });
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    const pick = (slot: number, label: string): HTMLButtonElement => [...document.querySelectorAll(`[data-provider="groq"] [data-slot="${slot}"] button`)].find((button) => button.textContent === label) as HTMLButtonElement;
    fireEvent.click(pick(1, "Disable"));
    await waitFor(() => expect(calls).toContain("PATCH /api/sandbox/free-keys/groq/1"));
    expect(JSON.parse(bodies[0] ?? "{}")).toEqual({ disabled: true });
  });

  test("Enable on a disabled key sends disabled false", async () => {
    const bodies: string[] = [];
    serve((method, url, body) => { if (method === "PATCH") bodies.push(body); return withKeys(method, url, body); });
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    const enable = [...document.querySelectorAll('[data-provider="groq"] [data-slot="4"] button')].find((button) => button.textContent === "Enable") as HTMLButtonElement;
    fireEvent.click(enable);
    await waitFor(() => expect(bodies.length).toBe(1));
    expect(JSON.parse(bodies[0] ?? "{}")).toEqual({ disabled: false });
  });

  test("with keys saved the paste box adds another key, and at 5 keys it stops", async () => {
    serve((method, url, body) => (method === "GET" && url.endsWith("/sandbox/free-keys")
      ? keys({ groq: { keySaved: true, keys: GROQ_KEYS }, cerebras: { keySaved: true, keys: [1, 2, 3, 4, 5].map((slot) => ({ slot, last4: `k${slot}k${slot}`, state: "ready", coolingSeconds: null })) } })
      : base(method, url, body)));
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    expect(screen.getByText("Add another Groq key")).toBeTruthy();
    expect(document.querySelector('[data-provider="cerebras"] #fk-key-cerebras')).toBeNull();
    expect(document.querySelector('[data-provider="cerebras"]')?.textContent).toContain("5 keys saved");
  });

  test("shows on a remote host that has a sandbox and reads through that host", async () => {
    const { selectHost, LOCAL_HOST } = await import("../../api/hosts");
    selectHost({ id: "windows-pc", name: "Windows PC" });
    const urls: string[] = [];
    serve((_m, url) => { urls.push(url); return base(_m, url, ""); });
    renderCard();
    await waitFor(() => expect(screen.getByText("Groq")).toBeTruthy());
    expect(urls.some((u) => u.includes("/api/remote/windows-pc/api/sandbox/free-keys"))).toBe(true);
    selectHost(LOCAL_HOST);
  });
});
