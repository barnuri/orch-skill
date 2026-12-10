import { describe, expect, test } from "bun:test";

import { orchPaths } from "../files/paths";
import { TempHome } from "../test-support/temp-home";
import type { ServerContext } from "../types/server-context";
import { aggregateHealth } from "./aggregate";
import { StatusSourceRegistry } from "./status-sources";

function context(home: string): ServerContext {
  return { paths: orchPaths(home), bindHost: "127.0.0.1", hostname: "test", tokenDigest: new Uint8Array(), requireToken: true, requireRemoteToken: true, harnesses: [], outcomes: [] };
}

describe("aggregateHealth", () => {
  test("reports healthy harnesses and provider errors independently", async () => {
    const home = TempHome.create();
    try {
      const summary = await aggregateHealth(context(home.path), {
        harnesses: async () => ({ probed_at: "2026-01-01T00:00:00Z", harnesses: [{ id: "opencode", kind: "cli", binary: "opencode", wired: true, description: "", needs: [], available: true, reason: "", enabled: true }] }),
        providers: async () => ({ providers: [{ name: "cerebras", status: "error", remaining_requests: 0, request_limit: 10, remaining_tokens: null, token_limit: null, cooldown_until: null, reset_at: null, message: "quota exhausted" }], message: null }),
        login: async () => ({ login: "logged_in", message: "opencode" }),
      });
      expect(summary.overall).toBe("error");
      expect(summary.harnesses[0]).toMatchObject({ status: "ok", login: "logged_in" });
      expect(summary.providers[0]?.status).toBe("error");
    } finally {
      home.dispose();
    }
  });

  test("keeps optional source errors from hiding other sections", async () => {
    const home = TempHome.create();
    try {
      new StatusSourceRegistry(home.path).create({ id: "agent", name: "Agent", url: "https://agent.test/health" });
      const summary = await aggregateHealth(context(home.path), {
        harnesses: async () => ({ probed_at: "", harnesses: [] }),
        providers: async () => ({ providers: [], message: null }),
        source: async (source) => ({ id: source.id, name: source.name, status: "error", checked_at: "2026-01-01T00:00:00Z", age_seconds: 0, message: "unreachable" }),
      });
      expect(summary.overall).toBe("error");
      expect(summary.sources).toHaveLength(1);
      expect(summary.harnesses).toEqual([]);
    } finally {
      home.dispose();
    }
  });
});
