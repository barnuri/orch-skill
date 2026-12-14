import { afterAll, describe, expect, test } from "bun:test";

import { startTestServer } from "../test-support/test-server";
import { LlmHubProbe } from "./llm-hub-probe";

const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (new URL(req.url).pathname === "/v1/models" ? Response.json({ data: [{ id: "m" }] }) : new Response("<html>", { headers: { "content-type": "text/html" } })) });
const probe = new LlmHubProbe({ env: { ORCH_SANDBOX_HUB_PORT: String(hub.port) } });
const owner = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true }, llmHubProbe: probe });
const stranger = startTestServer({ sandboxAccess: { visible: async () => false, owner: async () => false }, llmHubProbe: probe });

afterAll(() => {
  owner.stop();
  stranger.stop();
  hub.stop(true);
});

describe("GET /api/sandbox/llm-hub", () => {
  test("the owner gets the typed reachability with the model count", async () => {
    const res = await owner.api("/api/sandbox/llm-hub");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "ready", url: `http://127.0.0.1:${hub.port}`, models: 1, message: "", fix: "" });
  });

  test("a host that is not the owner gets the same 404 as an unknown path", async () => {
    expect((await stranger.api("/api/sandbox/llm-hub")).status).toBe(404);
  });
});
