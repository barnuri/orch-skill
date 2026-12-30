import { afterEach, describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";

import { HostRegistry } from "../../../skills/orch/core/state/hosts.ts";
import { startTestServer } from "../test-support/test-server";
import { createLeaf } from "../tls/gen";
import type { TestServerHandle } from "../types/test-server-handle";

const OWNER = { visible: async () => true, owner: async () => true };
const STRANGER = { visible: async () => false, owner: async () => false };
const REMOTE_TOKEN = "remote-secret";
const servers: TestServerHandle[] = [];
const stoppers: Array<{ stop: (closeActiveConnections?: boolean) => Promise<void> }> = [];

function local(access = OWNER): TestServerHandle {
  const server = startTestServer({ sandboxAccess: access });
  servers.push(server);
  return server;
}

/** A plain-http fake of the in-cluster orch. The built-in host reaches it because the test moves its port. */
function fakeInnerOrch(seen: Request[] = []) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      seen.push(req.clone());
      const path = new URL(req.url).pathname;
      if (path === "/api/health") return Response.json({ ok: true, version: "inner-1" });
      if (path === "/api/profiles") return Response.json({ profiles: ["opencode-hub"] });
      if (path === "/api/echo") return Response.json({ body: await req.text() });
      return new Response("nope", { status: 404 });
    },
  });
  stoppers.push(server);
  process.env.ORCH_HOST_TEST_BUILTIN_PORT = String(server.port);
  return server;
}

async function fakeRemote(handler: (req: Request) => Response | Promise<Response>) {
  process.env.ORCH_HOST_TEST_ALLOW_LOOPBACK = "1";
  const material = await createLeaf({ ca: null, commonName: "127.0.0.1", sans: [{ type: "ip", value: "127.0.0.1" }], days: 1, now: Date.now() });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, tls: { cert: material.certPem, key: material.keyPem }, fetch: handler });
  stoppers.push(server);
  return { url: `https://127.0.0.1:${server.port}`, fingerprint: new X509Certificate(material.certPem).fingerprint256 };
}

function register(srv: TestServerHandle, remote: { url: string; fingerprint: string }, id = "win", name = "Windows PC"): void {
  new HostRegistry(srv.home.path).add({ id, name, url: remote.url, token: REMOTE_TOKEN, allow_lan: true, tls_fingerprint: remote.fingerprint });
}

const SANDBOX_ENTRY = { id: "agent-sandbox", name: "Agent Sandbox", url: "http://127.0.0.1:6743", token_file: "", added_at: "2026-12-14T00:00:00.000Z", allow_lan: false, builtin: true };

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop();
  for (const server of stoppers.splice(0)) await server.stop(true);
  delete process.env.ORCH_HOST_TEST_BUILTIN_PORT;
  delete process.env.ORCH_HOST_TEST_ALLOW_LOOPBACK;
});

describe("built-in Agent Sandbox host", () => {
  test("the owner does not see it while the sandbox orch does not answer", async () => {
    process.env.ORCH_HOST_TEST_BUILTIN_PORT = "1";
    const body = await (await local().api("/api/hosts?refresh=1")).json() as { items: Array<Record<string, unknown>> };
    expect(body.items.find((item) => item.id === "agent-sandbox")).toBeUndefined();
  });

  test("the owner sees it in the host list, flagged builtin, without a token file", async () => {
    const inner = fakeInnerOrch();
    const body = await (await local().api("/api/hosts")).json() as { items: Array<Record<string, unknown>> };
    const entry = body.items.find((item) => item.id === "agent-sandbox");
    expect(entry).toMatchObject({ name: "This PC - Agent Sandbox", builtin: true, token_file: "", label: "inside the sandbox cluster", url: `http://127.0.0.1:${inner.port}` });
  });

  test("a non-owner does not see it and every route answers 404", async () => {
    const srv = local(STRANGER);
    const body = await (await srv.api("/api/hosts")).json() as { items: unknown[] };
    expect(body.items).toEqual([]);
    for (const [method, path] of [["GET", "/api/remote/agent-sandbox/api/profiles"], ["POST", "/api/remote/agent-sandbox/api/echo"], ["POST", "/api/hosts/agent-sandbox/test"]] as const) {
      expect((await srv.api(path, { method, body: method === "POST" ? "{}" : undefined })).status).toBe(404);
    }
  });

  test("it cannot be removed, and a user cannot register the id or an http loopback url", async () => {
    const srv = local();
    expect((await srv.api("/api/hosts/agent-sandbox", { method: "DELETE" })).status).toBe(400);
    const json = { "Content-Type": "application/json" };
    const taken = await srv.api("/api/hosts", { method: "POST", headers: json, body: JSON.stringify({ id: "agent-sandbox", name: "X", url: "https://100.88.1.2", token: "t" }) });
    expect(taken.status).toBe(400);
    const http = await srv.api("/api/hosts", { method: "POST", headers: json, body: JSON.stringify({ id: "mine", name: "X", url: "http://127.0.0.1:6743", token: "t" }) });
    expect(http.status).toBe(400);
  });

  test("the proxy reaches the inner orch, forwards bodies and never forwards the dashboard token", async () => {
    const seen: Request[] = [];
    fakeInnerOrch(seen);
    const srv = local();
    expect(await (await srv.api("/api/remote/agent-sandbox/api/profiles")).json()).toEqual({ profiles: ["opencode-hub"] });
    const echo = await srv.api("/api/remote/agent-sandbox/api/echo", { method: "POST", body: "hello" });
    expect(await echo.json()).toEqual({ body: "hello" });
    expect(seen.every((req) => req.headers.get("authorization") === null)).toBe(true);
    const test = await (await srv.api("/api/hosts/agent-sandbox/test", { method: "POST" })).json() as { status: string; remote_version: string };
    expect(test).toMatchObject({ status: "ok", remote_version: "inner-1" });
  });

  test("when the port-forward is down the error names the exact fix", async () => {
    const dead = fakeInnerOrch();
    const port = dead.port;
    await dead.stop(true);
    process.env.ORCH_HOST_TEST_BUILTIN_PORT = String(port);
    const srv = local();
    const response = await srv.api("/api/remote/agent-sandbox/api/profiles");
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toContain("launchctl kickstart -k gui/$(id -u)/com.barnuri.agent-sandbox");
    const test = await (await srv.api("/api/hosts/agent-sandbox/test", { method: "POST" })).json() as { status: string; message: string };
    expect(test.status).toBe("error");
    expect(test.message).toContain("Restart the sandbox autostart");
  });
});

describe("Agent Sandbox of a registered remote host", () => {
  function remoteWithSandbox(seen: Array<{ path: string; auth: string | null }> = [], health = 200) {
    return fakeRemote((req) => {
      const path = new URL(req.url).pathname;
      seen.push({ path, auth: req.headers.get("authorization") });
      if (path === "/api/hosts") return Response.json({ items: [SANDBOX_ENTRY] });
      if (path === "/api/remote/agent-sandbox/api/health") return Response.json({ ok: true, version: "inner-2" }, { status: health });
      if (path === "/api/remote/agent-sandbox/api/profiles") return Response.json({ profiles: ["remote-inner"] });
      if (path === "/api/health") return Response.json({ ok: true });
      return new Response("nope", { status: 404 });
    });
  }

  test("is listed as '<host name> - Agent Sandbox' right below its host, with id '<host id>--agent-sandbox'", async () => {
    const srv = local();
    register(srv, await remoteWithSandbox());
    const body = await (await srv.api("/api/hosts")).json() as { items: Array<Record<string, unknown>> };
    expect(body.items.map((item) => item.id)).toEqual(["win", "win--agent-sandbox"]);
    expect(body.items[1]).toMatchObject({ name: "Windows PC - Agent Sandbox", builtin: true, via: "win", token_file: "" });
  });

  test("two hops: the first follows the target policy with the remote token, the second path is the remote's", async () => {
    const seen: Array<{ path: string; auth: string | null }> = [];
    const srv = local();
    register(srv, await remoteWithSandbox(seen));
    const response = await srv.api("/api/remote/win--agent-sandbox/api/profiles");
    expect(await response.json()).toEqual({ profiles: ["remote-inner"] });
    expect(seen.at(-1)).toEqual({ path: "/api/remote/agent-sandbox/api/profiles", auth: `Bearer ${REMOTE_TOKEN}` });
    const test = await (await srv.api("/api/hosts/win--agent-sandbox/test", { method: "POST" })).json() as { status: string; remote_version: string };
    expect(test).toMatchObject({ status: "ok", remote_version: "inner-2" });
  });

  test("a remote without a sandbox, or whose sandbox does not answer, is not listed", async () => {
    const without = local();
    register(without, await fakeRemote((req) => (new URL(req.url).pathname === "/api/hosts" ? Response.json({ items: [] }) : new Response("nope", { status: 404 }))));
    expect(((await (await without.api("/api/hosts")).json()) as { items: unknown[] }).items).toHaveLength(1);
    const dead = local();
    register(dead, await remoteWithSandbox([], 502));
    const ids = ((await (await dead.api("/api/hosts")).json()) as { items: Array<{ id: string }> }).items.map((item) => item.id);
    expect(ids).toEqual(["win"]);
  });

  test("a non-owner sees no remote sandbox host and the route answers 404", async () => {
    const srv = local(STRANGER);
    register(srv, await remoteWithSandbox());
    const ids = ((await (await srv.api("/api/hosts")).json()) as { items: Array<{ id: string }> }).items.map((item) => item.id);
    expect(ids).toEqual(["win"]);
    expect((await srv.api("/api/remote/win--agent-sandbox/api/profiles")).status).toBe(404);
  });
});

test("one trace crosses both discovery calls; an invalid health 200 is not up", async () => {
  const traces: (string | null)[] = [];
  const srv = local();
  register(srv, await fakeRemote((req) => {
    traces.push(req.headers.get("x-sandbox-trace"));
    return Response.json(new URL(req.url).pathname === "/api/hosts" ? { items: [SANDBOX_ENTRY] } : { ok: false });
  }));
  const res = await srv.api("/api/hosts", { headers: { "x-sandbox-trace": "not-a-valid-id" } });
  const trace = res.headers.get("x-sandbox-trace");
  expect(trace).toMatch(/^[0-9a-f-]{36}$/);
  expect(traces).toEqual([trace, trace]);
  expect((await res.json() as { items: unknown[] }).items).toHaveLength(1);
});
