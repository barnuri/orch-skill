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
    keySaved: false, keys: [], models: null, coolingSeconds: null, note: "", cooldownReason: "", cooledUntilMs: null, ...over,
  };
}

function keys(over: Record<string, Record<string, unknown>> = {}): Record<string, unknown> {
  return { hub: "ready", rows: FREE_KEY_PROVIDERS.map((p) => row(p.id, over[p.id])), order: FREE_KEY_PROVIDERS.map((p) => p.id) };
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
    await waitFor(() => expect(screen.getAllByText("Groq")).toBeTruthy());
    for (const p of FREE_KEY_PROVIDERS) expect(screen.getAllByText(p.name)).toBeTruthy();
    expect(document.querySelectorAll(".sbx-fk-row").length).toBe(FREE_KEY_PROVIDERS.length);
    expect(document.querySelectorAll(".sbx-fk-logo img").length).toBe(FREE_KEY_PROVIDERS.length);
    expect(screen.getAllByText("No key").length).toBeGreaterThan(0);
    expect(document.querySelectorAll(".sbx-fk-row .chip.waiting, .sbx-fk-row .chip").length).toBeGreaterThan(0);
    expect(Array.from(document.querySelectorAll(".sbx-fk-row .chip")).filter((chip) => chip.textContent === "may-train").length).toBe(2);
  });

  test("gemini row links to AI Studio, shows may-train and takes a key", async () => {
    serve(base);
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    const gemini = document.querySelector('.sbx-fk-row[data-provider="gemini"]') as HTMLElement;
    expect(gemini.textContent).toContain("may-train");
    expect(document.querySelector("#fk-key-gemini")).not.toBeNull();
    expect(gemini.innerHTML).toContain("aistudio.google.com/apikey");
  });

  test("kilo has no paste box and cloudflare asks for the account id", async () => {
    serve(base);
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    expect(document.querySelector('.sbx-fk-row[data-provider="kilo"] input')).toBeNull();
    expect(document.querySelector('.sbx-fk-row[data-provider="cloudflare"] #fk-account-cloudflare')).not.toBeNull();
  });

  test("save sends a PUT, clears the box and never shows the key", async () => {
    const calls = serve(base);
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    const input = document.querySelector("#fk-key-groq") as HTMLInputElement;
    fireEvent.change(input, { target: { value: SECRET } });
    fireEvent.click(document.querySelector('.sbx-fk-row[data-provider="groq"] button.btn-primary, [data-provider="groq"] .sbx-fk-actions button') as HTMLButtonElement);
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
    await waitFor(() => screen.getAllByText("Groq"));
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
    await waitFor(() => expect(screen.getAllByText("Groq")).toBeTruthy());
    expect(urls.some((u) => u.includes("/api/remote/windows-pc/api/sandbox/free-keys"))).toBe(true);
    selectHost(LOCAL_HOST);
  });

  test("filter chips narrow the list and an empty result offers Clear filters", async () => {
    serve((m, u, b) => base(m, u, b));
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    fireEvent.click(screen.getByRole("button", { name: /^Working/ }));
    expect(document.querySelectorAll(".sbx-fk-row").length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /^No-train/ }));
    expect(document.querySelectorAll(".sbx-fk-row").length).toBeGreaterThan(1);
    fireEvent.change(screen.getByPlaceholderText(/Search \d+ providers/), { target: { value: "zzzz" } });
    expect(screen.getByText("No provider matches")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(document.querySelectorAll(".sbx-fk-row").length).toBe(FREE_KEY_PROVIDERS.length);
  });

  test("Test all posts one test per usable provider and shows each result", async () => {
    const calls = serve((m, u, b) => {
      if (m === "POST" && u.endsWith("/groq/test")) return { ok: true, latencyMs: 420, message: "Answered." };
      return base(m, u, b);
    });
    globalThis.fetch = ((orig) => (async (input: RequestInfo | URL, init?: RequestInit) => orig(input, init)) as typeof fetch)(globalThis.fetch);
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    fireEvent.click(screen.getByRole("button", { name: "Test all" }));
    await waitFor(() => expect(calls.some((c) => c === "POST /api/sandbox/free-keys/kilo/test")).toBe(true));
    expect(calls.filter((c) => c.endsWith("/test")).length).toBe(1);
  });

  test("the chain names who serves now and Down saves the new order", async () => {
    const calls = serve((m, u, b) => {
      if (m === "PUT" && u.endsWith("/free-keys-order")) return keys();
      return base(m, u, b);
    });
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    expect(screen.getByTestId("chain-now").textContent).toContain("Kilo");
    fireEvent.click(screen.getByRole("button", { name: "Move Groq down" }));
    await waitFor(() => expect(calls).toContain("PUT /api/sandbox/free-keys-order"));
    await waitFor(() => expect(screen.getByTestId("chain-message").textContent).toBe("Order saved."));
  });

  test("bulk import shows providers and last 4 only, never the key, and posts one request", async () => {
    let body = "";
    const calls = serve((m, u, b) => {
      if (m === "POST" && u.endsWith("/free-keys/import")) {
        body = b;
        return { file: true, secret: true, restarted: true, error: "", keys: keys(), results: [{ provider: "groq", status: "saved" }, { provider: "zai", status: "duplicate" }] };
      }
      return base(m, u, b);
    });
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    fireEvent.click(screen.getByText("Import keys from a .env block or a list"));
    fireEvent.change(document.querySelector("#fk-import-text") as HTMLTextAreaElement, { target: { value: `GROQ_API_KEY=${SECRET}\nZAI_API_KEY=zai_secret_value_9999\nOTHER=nothing_known_here1` } });
    fireEvent.click(screen.getByRole("button", { name: "Read keys" }));
    const confirm = screen.getByTestId("import-confirm");
    expect(confirm.textContent).toContain("…3456");
    expect(confirm.textContent).not.toContain(SECRET);
    expect((document.querySelector("#fk-import-text") as HTMLTextAreaElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Import 2 keys" }));
    await waitFor(() => expect(screen.getByTestId("import-message").textContent).toContain("already saved"));
    expect(calls.filter((c) => c.endsWith("/free-keys/import")).length).toBe(1);
    expect(JSON.parse(body).items.length).toBe(2);
    expect(document.body.textContent).not.toContain(SECRET);
  });

  test("a cooling provider shows its quota hint and the last limit time", async () => {
    serve((m, u, b) => (u.endsWith("/sandbox/free-keys") ? keys({ groq: { state: "cooling", coolingSeconds: 120, cooledUntilMs: Date.now() + 120_000, cooldownReason: "429 rate limited", keys: [{ last4: "1111", enabled: true, state: "cooling", coolingSeconds: 120 }] } }) : base(m, u, b)));
    renderCard();
    await waitFor(() => screen.getAllByText("Groq"));
    expect(screen.getByTestId("fk-quota-groq").textContent).toContain("Last limit: cooling until");
    expect(screen.getByTestId("fk-quota-groq").textContent).toContain("429 rate limited");
  });
});
