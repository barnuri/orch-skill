import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { HostRegistration } from "../../shared/types/hosts";
import { apiBase, hostQueryKey, hostsApi, LOCAL_HOST, selectHost } from "./hosts";

const realFetch = globalThis.fetch;
const stored = new Map<string, string>();
const host: HostRegistration = {
  id: "workstation",
  name: "Workstation",
  url: "https://workstation.example:6724",
  token_file: "hidden-token-file",
  added_at: "2026-12-10T10:00:00Z",
  allow_lan: false,
};

beforeEach(() => {
  stored.clear();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  };
  selectHost(LOCAL_HOST);
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete (globalThis as Record<string, unknown>).localStorage;
});

describe("selected hosts", () => {
  test("defaults to local and creates a host-scoped remote API base", () => {
    expect(apiBase()).toBe("/api");
    expect(hostQueryKey()).toBe("local");
    selectHost(host);
    expect(apiBase()).toBe("/api/remote/workstation/api");
    expect(hostQueryKey()).toBe("workstation");
    selectHost(LOCAL_HOST);
    expect(apiBase()).toBe("/api");
  });

  test("persists only the public host identity", () => {
    selectHost(host);
    const saved = stored.get("orch-selected-host");
    expect(saved).toBe(JSON.stringify({ id: "workstation", name: "Workstation" }));
    expect(saved).not.toContain("token");
    expect(saved).not.toContain("token_file");
  });

  test("host administration stays on the local hosts API", async () => {
    let requested = "";
    globalThis.fetch = ((url: string) => {
      requested = url;
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }) as typeof fetch;
    selectHost(host);
    await hostsApi.list();
    expect(requested).toBe("/api/hosts");
  });
});
