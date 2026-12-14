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
    provider, name: meta?.name ?? provider, dataPolicy: provider === "mistral" || provider === "gemini" ? "may-train" : "no-train",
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
  if (method === "PUT") return { file: true, secret: true, restarted: true, error: "", keys: keys() };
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
    expect(screen.getAllByText("may-train").length).toBe(2);
  });

  test("gemini row links to AI Studio, shows may-train and takes a key", async () => {
    serve(base);
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    const gemini = document.querySelector('[data-provider="gemini"]') as HTMLElement;
    expect(gemini.textContent).toContain("may-train");
    expect(document.querySelector("#fk-key-gemini")).not.toBeNull();
    expect(gemini.innerHTML).toContain("aistudio.google.com/apikey");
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

  test("lists each key by last 4 with its state and sends PATCH and DELETE", async () => {
    const items = [{ last4: "1111", enabled: true, state: "cooling", coolingSeconds: 42 }, { last4: "2222", enabled: true, state: "invalid", coolingSeconds: null }, { last4: "3333", enabled: false, state: "disabled", coolingSeconds: null }];
    const withKeys = keys({ groq: { keySaved: true, state: "ready", keys: items } });
    const calls = serve((method, url) => {
      if (url.endsWith("/capabilities")) return { sandbox: true, sandboxInstall: true };
      if (method === "PATCH" || method === "DELETE") return { file: true, secret: true, restarted: true, error: "", keys: withKeys };
      return withKeys;
    });
    renderCard();
    await waitFor(() => screen.getByText("Groq"));
    const rows = [...document.querySelectorAll('[data-provider="groq"] .sbx-fk-key')];
    expect(rows.map((r) => r.getAttribute("data-last4"))).toEqual(["1111", "2222", "3333"]);
    expect(rows[0]?.textContent).toContain("Cooling 42s");
    expect(rows[1]?.textContent).toContain("Invalid");
    expect(rows[2]?.textContent).toContain("Disabled");
    expect(document.querySelector(".sbx-fk-keys")?.innerHTML).not.toContain("gsk_");
    const button = (row: Element | undefined, label: string) => [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label) as HTMLButtonElement;
    fireEvent.click(button(rows[0], "Disable"));
    await waitFor(() => expect(calls.some((c) => c.startsWith("PATCH") && c.endsWith("/free-keys/groq/1111"))).toBe(true));
    fireEvent.click(button(rows[2], "Remove"));
    await waitFor(() => expect(calls.some((c) => c.startsWith("DELETE") && c.endsWith("/free-keys/groq/3333"))).toBe(true));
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
