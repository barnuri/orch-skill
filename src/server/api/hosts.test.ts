import { afterEach, describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";

import { HostRegistry } from "../../../skills/orch/core/state/hosts.ts";
import { startTestServer } from "../test-support/test-server";
import { createLeaf } from "../tls/gen";
import type { TestServerHandle } from "../types/test-server-handle";
import { MAX_REMOTE_RESPONSE_BYTES } from "../hosts/client";

const TOKEN = "remote-secret";
const servers: TestServerHandle[] = [];
const remotes: Array<{ stop: (closeActiveConnections?: boolean) => Promise<void> }> = [];

function local(): TestServerHandle {
  const server = startTestServer();
  servers.push(server);
  return server;
}

function addRemote(srv: TestServerHandle, remoteUrl: string, tlsFingerprint?: string): void {
  new HostRegistry(srv.home.path).add({
    id: "remote",
    name: "Remote",
    url: remoteUrl,
    token: TOKEN,
    allow_lan: true,
    ...(tlsFingerprint === undefined ? {} : { tls_fingerprint: tlsFingerprint }),
  });
}

async function remote(handler: (req: Request) => Response | Promise<Response>) {
  process.env.ORCH_HOST_TEST_ALLOW_LOOPBACK = "1";
  const material = await createLeaf({
    ca: null,
    commonName: "127.0.0.1",
    sans: [{ type: "ip", value: "127.0.0.1" }],
    days: 1,
    now: Date.now(),
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, tls: { cert: material.certPem, key: material.keyPem }, fetch: handler });
  remotes.push(server);
  return { url: `https://127.0.0.1:${server.port}`, fingerprint: new X509Certificate(material.certPem).fingerprint256 };
}

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop();
  for (const server of remotes.splice(0)) await server.stop(true);
  delete process.env.ORCH_HOST_TEST_ALLOW_LOOPBACK;
});

describe("hosts API", () => {
  test("host management never returns the token", async () => {
    const srv = local();
    const created = await srv.api("/api/hosts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "remote", name: "Remote", url: "https://100.88.1.2", token: TOKEN }),
    });
    expect(created.status).toBe(201);
    const createdText = await created.text();
    expect(createdText).not.toContain(TOKEN);
    const listed = await srv.api("/api/hosts");
    expect(await listed.text()).not.toContain(TOKEN);
    expect(new HostRegistry(srv.home.path).token("remote")).toBe(TOKEN);
  });

  test("proxy forwards PUT and PATCH with their body (profile usage, profile save)", async () => {
    const seen: string[] = [];
    const upstream = await remote(async (req) => {
      seen.push(`${req.method} ${new URL(req.url).pathname} ${await req.text()}`);
      return Response.json({ ok: true });
    });
    const srv = local();
    addRemote(srv, upstream.url, upstream.fingerprint);
    for (const method of ["PUT", "PATCH"]) {
      const res = await srv.api("/api/remote/remote/api/profiles/p/usage", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ usage: "both" }),
      });
      expect(res.status).toBe(200);
    }
    expect(seen).toEqual([
      'PUT /api/profiles/p/usage {"usage":"both"}',
      'PATCH /api/profiles/p/usage {"usage":"both"}',
    ]);
  });

  test("proxy strips browser credentials, adds only the remote token, and streams SSE", async () => {
    let seenAuth = "";
    let seenCookie = "";
    const upstream = await remote(async (req) => {
      seenAuth = req.headers.get("authorization") ?? "";
      seenCookie = req.headers.get("cookie") ?? "";
      return new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode("event: one\ndata: 1\n\n"));
          await new Promise((resolve) => setTimeout(resolve, 10));
          controller.enqueue(new TextEncoder().encode("event: two\ndata: 2\n\n"));
          controller.close();
        },
      }), { headers: { "Content-Type": "text/event-stream", "Set-Cookie": "remote=secret" } });
    });
    const srv = local();
    addRemote(srv, upstream.url, upstream.fingerprint);

    const response = await srv.api("/api/remote/remote/api/events", { headers: { Cookie: "browser=secret" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe("event: one\ndata: 1\n\nevent: two\ndata: 2\n\n");
    expect(seenAuth).toBe(`Bearer ${TOKEN}`);
    expect(seenCookie).toBe("");
  });

  test("proxy drops content-encoding because fetch already decoded the body", async () => {
    const payload = JSON.stringify({ ok: true, text: "x".repeat(2000) });
    const upstream = await remote(() => new Response(Bun.gzipSync(new TextEncoder().encode(payload)), {
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
    }));
    const srv = local();
    addRemote(srv, upstream.url, upstream.fingerprint);

    const response = await srv.api("/api/remote/remote/api/profiles");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe(payload);
  });

  test("proxy passes a 304 not-modified answer through instead of treating it as a redirect", async () => {
    const upstream = await remote((req) => (req.headers.get("if-none-match") === '"v1"' ? new Response(null, { status: 304, headers: { ETag: '"v1"' } }) : Response.json({ ok: true })));
    const srv = local();
    addRemote(srv, upstream.url, upstream.fingerprint);

    const response = await srv.api("/api/remote/remote/api/profiles", { headers: { "If-None-Match": '"v1"' } });
    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe('"v1"');
  });

  test("blocks redirects, SSRF targets, and oversized responses", async () => {
    const srv = local();
    const redirect = await remote(() => Response.redirect("https://example.com", 302));
    addRemote(srv, redirect.url, redirect.fingerprint);
    const blocked = await srv.api("/api/remote/remote/api/redirect");
    expect(blocked.status).toBe(400);
    expect(await blocked.text()).not.toContain(TOKEN);

    new HostRegistry(srv.home.path).remove("remote");
    const large = await remote(() => new Response("x".repeat(MAX_REMOTE_RESPONSE_BYTES + 1)));
    addRemote(srv, large.url, large.fingerprint);
    const oversized = await srv.api("/api/remote/remote/api/large");
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: "remote body is too large" });

    new HostRegistry(srv.home.path).remove("remote");
    new HostRegistry(srv.home.path).add({ id: "remote", name: "Loopback", url: "https://127.0.0.1:1", token: TOKEN });
    const loopback = await srv.api("/api/remote/remote/api/health");
    expect(loopback.status).toBe(400);
  });

  test("test endpoint reports status, latency and remote version", async () => {
    const upstream = await remote(() => Response.json({ pid: 1, version: "9.1" }));
    const srv = local();
    addRemote(srv, upstream.url, upstream.fingerprint);

    const response = await srv.api("/api/hosts/remote/test", { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "remote", status: "ok", http_status: 200, remote_version: "9.1" });
  });

  test("rejects a mismatched certificate pin and wrong local auth", async () => {
    const upstream = await remote(() => Response.json({ ok: true }));
    const srv = local();
    addRemote(srv, upstream.url, "AA:".repeat(31) + "AA");

    const response = await srv.api("/api/hosts/remote/test", { method: "POST" });
    expect(await response.json()).toMatchObject({ status: "error", message: "remote TLS certificate fingerprint did not match" });

    const unauthorized = await srv.api("/api/hosts", {}, false);
    expect(unauthorized.status).toBe(401);
  });

  test("rejects oversized request bodies before contacting the remote", async () => {
    let contacted = false;
    const upstream = await remote(() => { contacted = true; return Response.json({ ok: true }); });
    const srv = local();
    addRemote(srv, upstream.url, upstream.fingerprint);

    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_REMOTE_RESPONSE_BYTES + 1));
        controller.close();
      },
    });
    const response = await srv.api("/api/remote/remote/api/upload", {
      method: "POST",
      body: oversized,
      duplex: "half",
    } as RequestInit);
    expect(response.status).toBe(413);
    expect(contacted).toBe(false);
  });
});
