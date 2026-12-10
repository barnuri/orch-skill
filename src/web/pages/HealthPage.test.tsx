import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import type { ReactNode } from "react";

const window = new Window({ url: "http://localhost" });
Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement });

const getDashboardHealth = mock(async () => ({ kind: "ok", body: healthy, etag: null }));
mock.module("../api/client", () => ({ api: { getDashboardHealth } }));

const { render, screen, cleanup } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { HealthPage } = await import("./HealthPage");
const { parseRoute, SECTION_HREF, NAV_LINKS } = await import("../router/route");

const healthy = {
  overall: "ok" as const,
  generated_at: "2026-01-01T00:00:00Z",
  server: { status: "ok" as const, message: "dashboard server is responding", pid: 42, bun_version: "1.4.4" },
  harnesses: [{ id: "opencode", status: "ok" as const, installed: true, enabled: true, wired: true, login: "unknown" as const, message: "installed; login state is unknown" }],
  providers: [{ name: "cerebras", status: "degraded" as const, remaining_requests: 2, request_limit: 10, remaining_tokens: null, token_limit: null, cooldown_until: null, reset_at: null, message: "low quota" }],
  provider_message: null,
  sources: [{ id: "agent", name: "Agent", status: "error" as const, checked_at: "2026-01-01T00:00:00Z", age_seconds: 120, message: "unreachable" }],
  warnings: ["Harness login state is unknown."],
};

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  getDashboardHealth.mockClear();
  getDashboardHealth.mockImplementation(async () => ({ kind: "ok", body: healthy, etag: null }));
});

afterEach(cleanup);

describe("HealthPage", () => {
  test("shows harness, quota, source, stale and warning states", async () => {
    render(wrap(<HealthPage />));
    expect(await screen.findByText("opencode")).toBeTruthy();
    expect(screen.getByText("2/10 requests")).toBeTruthy();
    expect(screen.getByText("low quota")).toBeTruthy();
    expect(screen.getByText("unreachable")).toBeTruthy();
    expect(screen.getByText("stale")).toBeTruthy();
    expect(screen.getByText("Harness login state is unknown.")).toBeTruthy();
  });

  test("shows empty section messages", async () => {
    getDashboardHealth.mockImplementation(async () => ({ kind: "ok", body: { ...healthy, harnesses: [], providers: [], sources: [], warnings: [] }, etag: null }));
    render(wrap(<HealthPage />));
    expect(await screen.findByText("No harnesses detected")).toBeTruthy();
    expect(screen.getByText("No providers reported")).toBeTruthy();
    expect(screen.getByText("No external sources")).toBeTruthy();
  });

  test("shows the request failure", async () => {
    getDashboardHealth.mockImplementation(async () => ({ kind: "network", message: "offline" } as never));
    render(wrap(<HealthPage />));
    expect(await screen.findByText("could not reach the dashboard")).toBeTruthy();
  });

  test("defines a navigable health route", () => {
    expect(parseRoute("#/health")).toEqual({ kind: "health" });
    expect(SECTION_HREF.health).toBe("#/health");
    expect(NAV_LINKS.some((link) => link.href === "#/health")).toBeTrue();
  });
});
