import { afterEach, describe, expect, test } from "bun:test";

import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

const servers: TestServerHandle[] = [];
afterEach(() => { for (const server of servers.splice(0)) { server.stop(); } });

function server(): TestServerHandle {
  const srv = startTestServer();
  servers.push(srv);
  return srv;
}

describe("health API", () => {
  test("lists, creates, updates and removes status sources", async () => {
    const srv = server();
    const created = await srv.api("/api/health/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "agent", name: "Agent", url: "http://agent.test/health", headers_from_env: { Authorization: "AGENT_TOKEN" } }) });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ id: "agent", timeout_ms: 5000, enabled: true, headers_from_env: { Authorization: "AGENT_TOKEN" } });

    const updated = await srv.api("/api/health/sources/agent", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ enabled: false });

    const listed = await srv.api("/api/health/sources");
    expect(await listed.json()).toMatchObject({ items: [{ id: "agent", enabled: false }] });
    expect((await srv.api("/api/health/sources/agent", { method: "DELETE" })).status).toBe(200);
    expect(await (await srv.api("/api/health/sources")).json()).toEqual({ items: [] });
  });

  test("rejects duplicate ids, credential URLs, and unknown sources", async () => {
    const srv = server();
    const body = JSON.stringify({ id: "agent", name: "Agent", url: "https://agent.test/health" });
    expect((await srv.api("/api/health/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body })).status).toBe(201);
    expect((await srv.api("/api/health/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body })).status).toBe(409);
    expect((await srv.api("/api/health/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "secret", name: "Secret", url: "https://user:secret@example.test/health" }) })).status).toBe(400);
    expect((await srv.api("/api/health/sources/missing", { method: "DELETE" })).status).toBe(404);
  });

  test("returns an aggregate dashboard health response", async () => {
    const response = await server().api("/api/health/dashboard");
    expect(response.status).toBe(200);
    const body = await response.json() as { server: { status: string }; harnesses: unknown[]; providers: unknown[]; sources: unknown[] };
    expect(body.server.status).toBe("ok");
    expect(Array.isArray(body.harnesses)).toBeTrue();
    expect(Array.isArray(body.providers)).toBeTrue();
    expect(Array.isArray(body.sources)).toBeTrue();
  });
});
