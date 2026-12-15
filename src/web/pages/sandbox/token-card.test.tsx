import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { TokenCard, TOKEN_URL } = await import("./TokenCard");
const { readTokenStatus, forbiddenProbesPassed } = await import("./token-status");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

const METRICS = {
  pat_valid: true,
  github: {
    account: "barnuri",
    repositories: ["barnuri/agent-sandbox-scratch"],
    permissions: [{ name: "Contents", access: "write" }, { name: "Issues", access: "write" }, { name: "Metadata", access: "read" }, { name: "Pull requests", access: "write" }],
    warnings: [],
  },
};

function renderCard(metrics: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const status = { state: "ready", message: "", health: "ok", checkedAt: null, metrics, refetch: () => undefined } as never;
  return render(<QueryClientProvider client={client}><TokenCard status={status} /></QueryClientProvider>);
}

describe("token warnings with repeated text", () => {
  test("readTokenStatus lists each warning once", () => {
    const status = readTokenStatus({ github: { account: "a", repositories: ["o/r", "o/r"], permissions: [], warnings: ["workflows is unexpectedly accessible.", "workflows is unexpectedly accessible.", "variables is unexpectedly accessible."] } });
    expect(status?.warnings).toEqual(["workflows is unexpectedly accessible.", "variables is unexpectedly accessible."]);
    expect(status?.repositories).toEqual(["o/r"]);
  });

  test("the card renders repeated entries without a React key error", () => {
    const errors: unknown[][] = [];
    const real = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      renderCard({ pat_valid: true, github: { account: "a", repositories: [], permissions: [{ name: "Contents", access: "write" }, { name: "Contents", access: "write" }], warnings: ["x unexpectedly accessible.", "x unexpectedly accessible."] } });
    } finally {
      console.error = real;
    }
    expect(errors.filter((args) => String(args[0]).includes("same key"))).toEqual([]);
  });
});

describe("token status", () => {
  test("reads login, repositories, permissions and pat_valid", () => {
    expect(readTokenStatus(METRICS)).toMatchObject({ patValid: true, account: "barnuri", repositories: ["barnuri/agent-sandbox-scratch"] });
    expect(readTokenStatus({})).toBeNull();
    expect(forbiddenProbesPassed(["secrets is unexpectedly accessible."])).toBe(false);
  });
});

describe("TokenCard", () => {
  test("shows the creation steps, the cluster token and pat_valid", async () => {
    globalThis.fetch = (async (_input: RequestInfo | URL) => json([])) as unknown as typeof fetch;
    renderCard(METRICS);
    expect(screen.getByText("pat_valid true")).toBeTruthy();
    expect(screen.getByText(TOKEN_URL)).toBeTruthy();
    expect(screen.getAllByText("Contents").length).toBeGreaterThan(0);
    expect(screen.getAllByText("403 as required").length).toBe(4);
  });

  test("a checked token goes to the validate endpoint and its result is shown", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/api/, "")}`);
      if (url.endsWith("/github/token/validate")) {
        return json({ valid: false, account: "barnuri", repositories: [], permissions: [{ name: "Contents", access: "none" }], extra_permissions: [], warnings: ["The token cannot see every selected repository."], checked_at: "2026-12-14T00:00:00Z" });
      }
      return json([]);
    }) as unknown as typeof fetch;
    renderCard({});
    fireEvent.change(screen.getByLabelText("Fine-grained token"), { target: { value: "github_pat_x" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(screen.getByText("The token cannot see every selected repository.")).toBeTruthy());
    expect(calls).toContain("POST /github/token/validate");
  });
});
