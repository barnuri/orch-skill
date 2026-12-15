import { describe, expect, test } from "bun:test";

import { probeLlmHubProviders, probeStatusSource } from "./probes";

const source = {
  id: "agent",
  name: "Agent",
  url: "https://agent.test/health",
  timeout_ms: 100,
  enabled: true,
  headers_from_env: {},
};

describe("health probes", () => {
  test("normalizes external source status and does not expose bodies on errors", async () => {
    const ok = await probeStatusSource(source, {
      now: () => new Date("2026-01-01T00:01:00Z"),
      fetch: async () =>
        Response.json({
          status: "degraded",
          message: "queue delayed",
          metrics: { queued: 3 },
          updated_at: "2026-01-01T00:00:00Z",
        }),
    });
    expect(ok).toMatchObject({ status: "degraded", age_seconds: 60, message: "queue delayed", metrics: { queued: 3 } });
    const bad = await probeStatusSource(source, {
      now: () => new Date("2026-01-01T00:01:00Z"),
      fetch: async () => new Response("secret body", { status: 503 }),
    });
    expect(bad.message).toBe("health endpoint returned 503");
    expect(bad.message).not.toContain("secret");
  });

  test("sends the token-file fallback as Authorization when the env variable is unset", async () => {
    let seen = "";
    const result = await probeStatusSource(source, {
      now: () => new Date(),
      fetch: async (_url, init) => {
        seen = new Headers(init?.headers).get("Authorization") ?? "";
        return Response.json({ status: "ok" });
      },
    }, "Bearer from-file");
    expect(seen).toBe("Bearer from-file");
    expect(result.status).toBe("ok");
  });

  test("reports disabled sources without making a request", async () => {
    let calls = 0;
    const result = await probeStatusSource(
      { ...source, enabled: false },
      {
        now: () => new Date(),
        fetch: async () => {
          calls += 1;
          return Response.json({ status: "ok" });
        },
      },
    );
    expect(result.status).toBe("unknown");
    expect(calls).toBe(0);
  });

  test("parses H3 provider quota aliases", async () => {
    const result = await probeLlmHubProviders("http://hub.test", "key", {
      now: () => new Date(),
      fetch: async (_url, init) => {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer key");
        return Response.json({
          providers: [
            { provider: "cerebras", remaining: 7, limit: 10, cooldown: null, reset: "2026-01-02T00:00:00Z" },
            { id: "mistral", available: false },
          ],
        });
      },
    });
    expect(result.message).toBeNull();
    expect(result.providers).toEqual([
      expect.objectContaining({
        name: "cerebras",
        remaining_requests: 7,
        request_limit: 10,
        reset_at: "2026-01-02T00:00:00Z",
        status: "ok",
      }),
      expect.objectContaining({ name: "mistral", status: "error" }),
    ]);
  });
  test("falls back to the profile list when provider health has no rows", async () => {
    const seen: string[] = [];
    const result = await probeLlmHubProviders("http://hub.test", "key", {
      now: () => new Date(),
      fetch: async (url) => {
        seen.push(url);
        if (url.endsWith("/api/providers/health")) return Response.json({ providers: [] });
        return Response.json({
          profiles: [
            { name: "copilot", enabled: true, healthy: true },
            { name: "local", enabled: true, healthy: false },
            { name: "off", enabled: false, healthy: null },
            { name: "idle", enabled: true, healthy: null },
          ],
        });
      },
    });
    expect(seen).toEqual(["http://hub.test/api/providers/health", "http://hub.test/api/profiles"]);
    expect(result.message).toBeNull();
    expect(result.providers.map((provider) => [provider.name, provider.status])).toEqual([
      ["copilot", "ok"],
      ["local", "error"],
      ["idle", "ok"],
    ]);
  });
});
