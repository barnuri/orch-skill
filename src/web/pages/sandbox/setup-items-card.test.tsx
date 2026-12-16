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

  test("reads the item deep link", () => {
    expect(linkedItem("#/sandbox/setup/items?item=nvidia")).toBe("nvidia");
    expect(linkedItem("#/sandbox/setup/items")).toBeNull();
  });
});
