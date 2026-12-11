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
});
