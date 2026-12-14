import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { api } from "./client";
import { LOCAL_HOST, selectHost } from "./hosts";
import { sandboxApi } from "./sandbox";
import { chatSessionsApi } from "./sandbox-chat";

const realFetch = globalThis.fetch;
const stored = new Map<string, string>();
let urls: string[] = [];

beforeEach(() => {
  urls = [];
  stored.clear();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  };
  globalThis.fetch = ((url: string) => {
    urls.push(String(url));
    return Promise.resolve(new Response("{}", { status: 404, headers: { "content-type": "application/json" } }));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  selectHost(LOCAL_HOST);
  globalThis.fetch = realFetch;
  delete (globalThis as Record<string, unknown>).localStorage;
});

async function requestsOn(host: { id: string; name: string }): Promise<string[]> {
  selectHost(host);
  await api.getCapabilities();
  await api.getStatusSources();
  await api.getDashboardHealth(true);
  await api.getDashboardHealth();
  await sandboxApi.overview(0);
  await sandboxApi.listTasks();
  await chatSessionsApi.list();
  return urls.map((url) => url.replace(/\?.*$/, ""));
}

describe("Sandbox pages on a sandbox host", () => {
  test("windows-pc--agent-sandbox reads the Windows PC orch, and only the Health page reads the in-cluster orch", async () => {
    const seen = await requestsOn({ id: "windows-pc--agent-sandbox", name: "Windows PC - Agent Sandbox" });
    expect(seen).toEqual([
      "/api/remote/windows-pc/api/capabilities",
      "/api/remote/windows-pc/api/health/sources",
      "/api/remote/windows-pc/api/health/dashboard",
      "/api/remote/windows-pc--agent-sandbox/api/health/dashboard",
      "/api/remote/windows-pc/api/sandbox/overview",
      "/api/remote/windows-pc/api/sandbox/tasks",
      "/api/remote/windows-pc/api/sandbox/chat/sessions",
    ]);
  });

  test("agent-sandbox reads the local orch", async () => {
    const seen = await requestsOn({ id: "agent-sandbox", name: "This PC - Agent Sandbox" });
    expect(seen.filter((url) => url.startsWith("/api/remote/agent-sandbox")).length).toBe(1);
    expect(seen.filter((url) => url.startsWith("/api/sandbox") || url === "/api/capabilities" || url === "/api/health/sources" || url === "/api/health/dashboard").length).toBe(6);
  });
});
