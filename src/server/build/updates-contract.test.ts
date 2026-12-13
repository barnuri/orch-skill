// test-tier: slow (real server, real git in the checkout)
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { installDom } from "../../web/test/dom";
import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

// The Updates page client (src/web/api/client.ts) against the real /api/build handlers: every response is parsed by
// the same zod schemas the page uses, so a server change that breaks the page fails here.
setDefaultTimeout(60_000);
const uninstall = installDom();
{ const m = new Map<string, string>(); (globalThis as any).sessionStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() }; }
const { ApiClient } = await import("../../web/api/client");
const { setToken } = await import("../../web/api/token");

const realFetch = globalThis.fetch;
let srv: TestServerHandle;

beforeEach(() => {
  srv = startTestServer();
  setToken(srv.token);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => realFetch(`${srv.url}${String(input)}`, init)) as typeof fetch;
});
afterEach(() => {
  srv.stop();
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

function seedDeploy(): void {
  const dir = join(srv.home.path, "deploy");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "current.json"), JSON.stringify({ sha: "a".repeat(40), ref: "origin/master", deployed_at: "2026-12-13T08:15:21.878Z", tests: "github checks green" }));
  writeFileSync(
    join(dir, "history.jsonl"),
    [
      { at: "2026-12-13T07:52:11.796Z", ref: "origin/master", ok: true, sha: "f".repeat(40), tests: "passed" },
      { at: "2026-12-13T08:06:17.736Z", ref: "origin/master", ok: false, reason: "GitHub checks failed: check=failure", tests: "failed", sha: "e".repeat(40), kept: "f".repeat(40) },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
}

describe("Updates page client against the real server", () => {
  test("getBuild parses: update availability, repo link, orch version, deploy", async () => {
    seedDeploy();
    const result = await new ApiClient().getBuild("/api");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.body.update).toEqual({ available: true, reason: null, setup: false, command: null });
    expect(result.body.deploy?.sha).toBe("a".repeat(40));
    expect(result.body.busy).toEqual({ chats_streaming: 0, runs_running: 0 });
    expect(result.body.orch_version).toMatch(/^\d+\.\d+/);
  });

  test("getBuild without a deploy: the host offers the one-time setup with the exact command", async () => {
    const result = await new ApiClient().getBuild("/api");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.body.deploy).toBeNull();
    expect(result.body.update).toMatchObject({ available: true, setup: true, command: "bun scripts/deploy.ts" });
    expect(result.body.update.reason).toContain("no deploy");
  });

  test("getDeployHistory parses newest first with the checks link of a failure", async () => {
    seedDeploy();
    const result = await new ApiClient().getDeployHistory("/api");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.body.items.map((i) => i.ok)).toEqual([false, true]);
    expect(result.body.items[0]).toMatchObject({ short: "eeeeeee", reason: "GitHub checks failed: check=failure" });
  });

  test("checkBuild answers a build state or a typed 502, never a malformed body", async () => {
    seedDeploy();
    const result = await new ApiClient().checkBuild("/api");
    if (result.kind === "ok") {
      expect(result.body.update.available).toBe(true);
    } else {
      expect(result).toMatchObject({ kind: "error", status: 502 });
      expect(result.kind === "error" && result.body?.error).toContain("git fetch failed");
    }
  });

  test("requestDeploy without a deploy runs the setup (a stub script here), and a second request is a typed 409 while it runs", async () => {
    const script = join(srv.home.path, "stub-deploy.ts");
    writeFileSync(script, "await Bun.sleep(1500);\n");
    process.env["ORCH_DEPLOY_SCRIPT"] = script;
    try {
      expect(await new ApiClient().requestDeploy("/api")).toMatchObject({ kind: "ok" });
      expect(await new ApiClient().requestDeploy("/api")).toMatchObject({ kind: "error", status: 409 });
    } finally {
      delete process.env["ORCH_DEPLOY_SCRIPT"];
    }
  });

  test("an old or foreign build body without the new fields still parses with defaults", async () => {
    globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({
      deploy: null, boot_at: "2026-01-01T00:00:00Z", boot_head: null, head: null, branch: null, stale: false, reasons: [],
      missing_commits: [{ sha: "a", subject: "s", date: "d" }], missing_total: 1, changed_files: { count: 0, newest: [] },
      uncommitted: { count: 0 }, busy: { chats_streaming: 0, runs_running: 0 }, error: null,
    }), { status: 200, headers: { "Content-Type": "application/json" } }))) as unknown as typeof fetch;
    const result = await new ApiClient().getBuild("/api/remote/old/api");
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.body.update).toEqual({ available: true, reason: null, setup: false, command: null });
      expect(result.body.repo_url).toBeNull();
      expect(result.body.missing_commits[0]?.author).toBe("");
    }
  });
});
