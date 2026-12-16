// test-tier: slow (real dispatch.ts profile and memory writes)
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";
import { MAX_BODY_BYTES } from "./document-routes";

const DISPATCH: string = resolve(import.meta.dir, "../../../skills/orch/scripts/dispatch.ts");
// The server's own background calls (harness list) go to the fake, so they never migrate a home
// while a test inspects it. Only runCli below uses the real CLI.
const FAKE_DISPATCH: string = resolve(import.meta.dir, "../test-support/fake-dispatch.ts");
const previousDispatch: string | undefined = process.env["ORCH_DISPATCH"];
process.env["ORCH_DISPATCH"] = FAKE_DISPATCH;
const ETAG_PATTERN = /^"[0-9a-f]{64}"$/;
const JSON_HEADERS: Record<string, string> = { "Content-Type": "application/json" };
const UTF8_NOTE: string = "résumé ✓ — 日本語";

const servers: TestServerHandle[] = [];

function server(): TestServerHandle {
  const srv = startTestServer();
  servers.push(srv);
  return srv;
}

function put(srv: TestServerHandle, path: string, body: string, extra: Record<string, string> = {}) {
  return srv.api(path, { method: "PUT", headers: { ...JSON_HEADERS, ...extra }, body });
}

function sha(srv: TestServerHandle, rel: string): string {
  return Bun.SHA256.hash(srv.home.read(rel), "hex");
}

function tmpLeftovers(srv: TestServerHandle): string[] {
  return readdirSync(srv.home.path).filter((name) => name.includes(".tmp"));
}

// The CLI is the other writer of these files; running it for real is the only way to prove the
// compare-and-write actually notices an out-of-band change. Spawned asynchronously so the
// concurrent tests overlap their CLI calls instead of blocking the event loop.
async function runCli(srv: TestServerHandle, args: readonly string[]): Promise<{ exitCode: number; stdout: string }> {
  const proc = Bun.spawn([process.execPath, DISPATCH, ...args], {
    env: { ...process.env, HARNESS_ORCH_HOME: srv.home.path },
    stdout: "pipe",
    stderr: "ignore",
  });
  const stdout = await new Response(proc.stdout).text();
  return { exitCode: await proc.exited, stdout };
}

// Every test owns its server and home, so the describes run concurrently and stop them all at the end.
afterAll(() => {
  for (const srv of servers.splice(0)) {
    srv.stop();
  }
  if (previousDispatch === undefined) {
    delete process.env["ORCH_DISPATCH"];
  } else {
    process.env["ORCH_DISPATCH"] = previousDispatch;
  }
});

describe.concurrent("GET /api/profiles", () => {
  test("the envelope carries the harness enum, the limits and a strong ETag", async () => {
    const srv = server();
    const res = await srv.api("/api/profiles");
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toMatch(ETAG_PATTERN);

    const body = await res.json();
    expect(body.harnesses).toContain("claude");
    expect(body.harnesses).toContain("freehand");
    // The shipped template must validate clean, or every fresh install opens with errors.
    expect(body.issues).toEqual([]);
    expect(body.limits.max_body_bytes).toBe(MAX_BODY_BYTES);
    expect(body.document.profiles["claude-default"].harness).toBe("claude");
  });

  test("an unchanged file answers 304", async () => {
    const srv = server();
    const etag = (await srv.api("/api/profiles")).headers.get("etag") ?? "";
    expect((await srv.api("/api/profiles", { headers: { "If-None-Match": etag } })).status).toBe(304);
  });

  // A hand-broken file must still open the editor, with the problem named, instead of 500ing.
  test("a corrupt file yields a null document and a root issue", async () => {
    const srv = server();
    srv.home.write("profiles.json", "{ not json");
    const body = await (await srv.api("/api/profiles")).json();
    expect(body.document).toBeNull();
    expect(body.issues[0].path).toBe("$");
    expect(body.issues[0].reason).toContain("not valid JSON");
  });
});

describe.concurrent("GET /api/memory", () => {
  test("an empty memory validates clean and exposes the outcome enum", async () => {
    const srv = server();
    const body = await (await srv.api("/api/memory")).json();
    expect(body.document).toEqual([]);
    expect(body.outcomes).toEqual(["success", "failure", "partial"]);
    expect(body.issues).toEqual([]);
  });
});

describe.concurrent("PUT happy path", () => {
  test("deleting the default Copilot profile survives subsequent CLI commands", async () => {
    const srv = server();
    expect((await runCli(srv, ["init"])).exitCode).toBe(0);
    const get = await srv.api("/api/profiles");
    const doc = (await get.json()).document;
    delete doc.profiles["copilot-default"];
    // copilot-default is the template's default profile, so the default moves first.
    doc.settings.default_profile = "claude-default";
    const saved = await put(srv, "/api/profiles", JSON.stringify(doc), {
      "If-Match": get.headers.get("etag") ?? "",
    });
    expect(saved.status).toBe(200);
    expect((await runCli(srv, ["profile", "list"])).exitCode).toBe(0);
    expect(JSON.parse(srv.home.read("profiles.json")).profiles["copilot-default"]).toBeUndefined();
  });

  test("a valid document is written atomically and the ETag matches the body", async () => {
    const srv = server();
    const get = await srv.api("/api/profiles");
    const etag = get.headers.get("etag") ?? "";
    const doc = (await get.json()).document;
    // `model` must name a catalog id and sit inside the profile's own allowlist.
    doc.profiles["claude-default"].model = "claude-haiku";
    doc.profiles["claude-default"].allowed_models = ["claude-haiku"];

    const res = await put(srv, "/api/profiles", JSON.stringify(doc), { "If-Match": etag });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(res.headers.get("etag")).toBe(body.etag);

    expect(JSON.parse(srv.home.read("profiles.json")).profiles["claude-default"].model)
      .toBe("claude-haiku");
    expect(srv.home.mode("profiles.json")).toBe(0o644);
    expect(tmpLeftovers(srv)).toEqual([]);
  });

  test("memory keeps UTF-8 bytes raw", async () => {
    const srv = server();
    const entry = [
      { ts: "2026-09-03T12:00:00Z", profile: "claude-default", outcome: "success", note: UTF8_NOTE },
    ];
    expect((await put(srv, "/api/memory", JSON.stringify(entry))).status).toBe(200);
    expect(srv.home.read("memory.json")).toContain(UTF8_NOTE);
    expect(JSON.parse(srv.home.read("memory.json"))[0].note).toBe(UTF8_NOTE);
  });

  test("a PUT with no If-Match still writes", async () => {
    const srv = server();
    expect((await put(srv, "/api/memory", "[]")).status).toBe(200);
  });
});

describe.concurrent("optimistic concurrency", () => {
  test("a stale If-Match is 412 and leaves the file untouched", async () => {
    const srv = server();
    const before = sha(srv, "profiles.json");
    const res = await put(srv, "/api/profiles", srv.home.read("profiles.json"), {
      "If-Match": '"0000000000000000000000000000000000000000000000000000000000000000"',
    });
    expect(res.status).toBe(412);
    const body = await res.json();
    expect(body.etag).toMatch(ETAG_PATTERN);
    expect(sha(srv, "profiles.json")).toBe(before);
  });

  // The real race: the browser holds an etag, the CLI writes, the browser saves.
  test("a CLI write between GET and PUT wins", async () => {
    const srv = server();
    const get = await srv.api("/api/memory");
    const staleEtag = get.headers.get("etag") ?? "";

    const added = await runCli(srv, ["memory", "add", "--profile", "claude-default", "--outcome", "success"]);
    expect(added.exitCode).toBe(0);

    const res = await put(srv, "/api/memory", "[]", { "If-Match": staleEtag });
    expect(res.status).toBe(412);

    // The CLI's row survived the rejected overwrite.
    expect(JSON.parse(srv.home.read("memory.json"))).toHaveLength(1);
    expect((await runCli(srv, ["memory", "list"])).stdout).toContain("claude-default");
  });
});

describe.concurrent("PUT rejections", () => {
  test("a validation failure is 400 with every issue and no write", async () => {
    const srv = server();
    const before = sha(srv, "profiles.json");
    const doc = { settings: {}, profiles: { bad: { harness: "nope" } } };

    const res = await put(srv, "/api/profiles", JSON.stringify(doc));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues.length).toBeGreaterThan(0);
    expect(typeof body.error).toBe("string");
    expect(sha(srv, "profiles.json")).toBe(before);
    expect(tmpLeftovers(srv)).toEqual([]);
  });

  // JSON.parse silently keeps the last duplicate; strict parsing refuses so a hand-edited file
  // can never lose a key without saying so.
  const badJson: readonly [string, string][] = [
    ["a duplicate key", '{"settings":{},"settings":{}}'],
    ["NaN", '{"settings":{"retention_days":NaN},"profiles":{}}'],
    ["not JSON at all", "not json"],
  ];
  for (const [label, body] of badJson) {
    test(`${label} is 400`, async () => {
      const srv = server();
      const res = await put(srv, "/api/profiles", body);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("JSON");
    });
  }

  test("an array root is reported at $", async () => {
    const srv = server();
    const res = await put(srv, "/api/profiles", "[]");
    expect(res.status).toBe(400);
    expect((await res.json()).issues[0].path).toBe("$");
  });

  test("a non-JSON media type is 415", async () => {
    const srv = server();
    const res = await srv.api("/api/memory", {
      method: "PUT",
      headers: { "Content-Type": "text/plain" },
      body: "[]",
    });
    expect(res.status).toBe(415);
  });

  test("a missing Content-Type is 415", async () => {
    const srv = server();
    const res = await srv.api("/api/memory", { method: "PUT", body: "[]" });
    expect(res.status).toBe(415);
  });

  test("an oversized declared body is 413 before it is read", async () => {
    const srv = server();
    const before = sha(srv, "memory.json");
    const body = "[".repeat(MAX_BODY_BYTES + 1);
    const res = await put(srv, "/api/memory", body);
    expect(res.status).toBe(413);
    expect(sha(srv, "memory.json")).toBe(before);
  });
});

describe.concurrent("repair", () => {
  test("a corrupt file can be fixed by a PUT", async () => {
    const srv = server();
    srv.home.write("memory.json", "{ not json");
    expect((await (await srv.api("/api/memory")).json()).document).toBeNull();

    expect((await put(srv, "/api/memory", "[]")).status).toBe(200);
    const body = await (await srv.api("/api/memory")).json();
    expect(body.document).toEqual([]);
    expect(body.issues).toEqual([]);
  });
});
