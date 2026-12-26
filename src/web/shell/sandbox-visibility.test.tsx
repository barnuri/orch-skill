import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { installDom } from "../test/dom";

installDom();
const { render, screen, cleanup, waitFor, configure } = await import("@testing-library/react");

// The first render is slow on Windows: allow it 10 s instead of the 1 s waitFor default.
configure({ asyncUtilTimeout: 10_000 });
setDefaultTimeout(15_000);
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { Rail, TabBar } = await import("./Rail");
const { SandboxRoute } = await import("./SandboxRoute");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  window.location.hash = "";
});

function serve(handler: () => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/capabilities")) return handler();
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

const capabilities = (sandbox: boolean, sandboxInstall: boolean = sandbox): Response =>
  new Response(JSON.stringify({ sandbox, sandboxInstall }), { status: 200, headers: { "Content-Type": "application/json" } });

function app(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}

const menu = (): string[] => screen.getAllByRole("link").map((a) => a.getAttribute("aria-label") ?? a.textContent ?? "");

describe("menu", () => {
  test("shows Sandbox when the server says visible", async () => {
    serve(() => capabilities(true));
    app(<Rail current="#/" collapsed={false} onToggle={() => {}} />);
    await waitFor(() => expect(menu()).toContain("Sandbox"));
  });

  test("hides Sandbox when the server says hidden", async () => {
    serve(() => capabilities(false));
    app(<Rail current="#/" collapsed={false} onToggle={() => {}} />);
    await waitFor(() => expect(menu()).toContain("Health"));
    await new Promise((r) => setTimeout(r, 30));
    expect(menu()).not.toContain("Sandbox");
  });

  test("hides Sandbox on the mobile tab bar when the request fails", async () => {
    serve(() => new Response("boom", { status: 500 }));
    app(<TabBar current="#/" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText("Sandbox")).toBeNull();
    expect(screen.getByText("Health")).toBeTruthy();
  });

  test("hides Sandbox while the answer is pending", () => {
    serve(() => new Promise<Response>(() => {}));
    app(<Rail current="#/" collapsed={false} onToggle={() => {}} />);
    expect(menu()).not.toContain("Sandbox");
  });
});

describe("terminal link", () => {
  const url = "https://terminal.example:7937";
  function serveWith(terminal: string | null, sandbox: boolean): void {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/capabilities")) return capabilities(sandbox, true);
      if (path.endsWith("/api/server-info")) {
        return Response.json({ https_port: 0, https_listening: false, https_url: null, trust_path: null, cert_source: null, cert_expires: null, problem: null, secure_link_hint: true, sandbox_terminal_url: terminal });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
  }
  const rail = () => app(<Rail current="#/sandbox/setup" collapsed={false} onToggle={() => {}} />);

  for (const sandbox of [true, false]) {
    test(`opens in a new tab, sandbox installed here: ${sandbox}`, async () => {
      serveWith(url, sandbox);
      rail();
      const link = await waitFor(() => screen.getByRole("link", { name: "Terminal" }));
      expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual([url, "_blank", "noopener noreferrer"]);
    });
  }

  test("is hidden when unset", async () => {
    serveWith(null, true);
    rail();
    await waitFor(() => expect(screen.getByRole("link", { name: "Setup" })).toBeTruthy());
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole("link", { name: "Terminal" })).toBeNull();
  });
});

describe("SandboxRoute", () => {
  test("renders the page when visible", async () => {
    serve(() => capabilities(true));
    app(<SandboxRoute><p>sandbox page</p></SandboxRoute>);
    await waitFor(() => expect(screen.getByText("sandbox page")).toBeTruthy());
  });

  test("redirects #/sandbox/* to the home page when hidden", async () => {
    serve(() => capabilities(false));
    window.location.hash = "#/sandbox/tasks";
    app(<SandboxRoute><p>sandbox page</p></SandboxRoute>);
    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(screen.queryByText("sandbox page")).toBeNull();
  });

  test("redirects when the capabilities request fails", async () => {
    serve(() => new Response("boom", { status: 500 }));
    window.location.hash = "#/sandbox";
    app(<SandboxRoute><p>sandbox page</p></SandboxRoute>);
    await waitFor(() => expect(window.location.hash).toBe("#/"));
  });
});
