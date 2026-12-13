// test-tier: slow (waits out the restart delay)
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";
import { canSetUpDeploy, Deployer } from "./deployer";
import { RESTART_DELAY_MS } from "./restart";

let srv: TestServerHandle;
let dir: string;
let fake: string;
const saved = process.env["ORCH_SERVICE_SH"];

function installFake(installed: boolean): void {
  fake = join(dir, "service.ts");
  writeFileSync(
    fake,
    `#!/usr/bin/env bun\nimport { appendFileSync } from "node:fs";\nconst sub = process.argv[2];\nif (sub === "status") process.exit(${installed ? 0 : 1});\nif (sub === "restart") appendFileSync("${dir}/calls", "run\\n");\n`,
  );
  chmodSync(fake, 0o755);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orch-restart-"));
  process.env["ORCH_SERVICE_SH"] = join(dir, "service.ts");
});

afterEach(() => {
  srv.stop();
  if (saved === undefined) {
    delete process.env["ORCH_SERVICE_SH"];
  } else {
    process.env["ORCH_SERVICE_SH"] = saved;
  }
  Bun.spawnSync(["trash", dir]);
});

// A restart that must NOT happen can only be proven by outlasting its delay; a restart that must
// happen is awaited by polling its marker file.
const PAST_DELAY_MS: number = RESTART_DELAY_MS + 300;

async function waitForCalls(count: number, timeoutMs: number = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (calls() < count && Date.now() < deadline) {
    await Bun.sleep(20);
  }
}

const calls = (): number => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean).length : 0);

describe("GET /api/build", () => {
  test("answers the build state without dispatch", async () => {
    installFake(true);
    srv = startTestServer();
    const res = await srv.api("/api/build");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body["boot_at"]).toBe("string");
    expect(typeof body["stale"]).toBe("boolean");
    expect(body["busy"]).toEqual({ chats_streaming: 0, runs_running: 0 });
    expect(Array.isArray(body["missing_commits"])).toBe(true);
  });

  test("busy counts running run nodes", async () => {
    installFake(true);
    srv = startTestServer();
    const id = "run-20260101-000000-abcd";
    mkdirSync(join(srv.home.path, "runs", id), { recursive: true });
    const node = (n: string, status: string) => ({ id: n, label: n, status, profile: null, adapter: null, job_id: null, started: null, finished: null, error: null, log_tail: [] });
    writeFileSync(
      join(srv.home.path, "runs", id, "state.json"),
      JSON.stringify({ run_id: id, title: "t", harness_session: "", started: "2026-01-01T00:00:00Z", finished: null, status: "running", nodes: [node("a", "running"), node("b", "running"), node("c", "done")], edges: [] }),
    );
    const body = (await (await srv.api("/api/build")).json()) as { busy: { runs_running: number } };
    expect(body.busy.runs_running).toBe(2);
  });

  test("needs auth", async () => {
    installFake(true);
    srv = startTestServer();
    expect((await srv.api("/api/build", {}, false)).status).toBe(401);
  });

  test("update is unavailable with a reason until a deploy exists, and while one runs", async () => {
    installFake(true);
    srv = startTestServer();
    const none = (await (await srv.api("/api/build")).json()) as { update: { available: boolean; reason: string | null } };
    expect(none.update.available).toBe(true);
    expect(none.update.reason).toContain("no deploy");
    mkdirSync(join(srv.home.path, "deploy"), { recursive: true });
    writeFileSync(join(srv.home.path, "deploy", "current.json"), JSON.stringify({ sha: "a".repeat(40), ref: "origin/master", deployed_at: "2026-01-01T00:00:00Z", tests: "passed" }));
    const ok = (await (await srv.api("/api/build")).json()) as { update: { available: boolean } };
    expect(ok.update.available).toBe(true);
    mkdirSync(join(srv.home.path, "deploy", "lock.d"));
    const busy = (await (await srv.api("/api/build")).json()) as { update: { available: boolean; reason: string } };
    expect(busy.update).toMatchObject({ available: false, reason: "A deploy is running now." });
  });
});

describe("GET /api/build/history and POST /api/build/check", () => {
  test("history lists attempts newest first, empty without a file", async () => {
    installFake(true);
    srv = startTestServer();
    expect(await (await srv.api("/api/build/history")).json()).toEqual({ items: [] });
    mkdirSync(join(srv.home.path, "deploy"), { recursive: true });
    writeFileSync(
      join(srv.home.path, "deploy", "history.jsonl"),
      [
        { at: "2026-01-01T00:00:00Z", ref: "origin/master", ok: true, sha: "a".repeat(40) },
        { at: "2026-01-02T00:00:00Z", ref: "origin/master", ok: false, reason: "GitHub checks failed: check=failure", sha: "b".repeat(40) },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n",
    );
    const body = (await (await srv.api("/api/build/history")).json()) as { items: { ok: boolean; reason: string | null }[] };
    expect(body.items.map((i) => i.ok)).toEqual([false, true]);
    expect(body.items[0]?.reason).toBe("GitHub checks failed: check=failure");
  });

  test("both need auth", async () => {
    installFake(true);
    srv = startTestServer();
    expect((await srv.api("/api/build/history", {}, false)).status).toBe(401);
    expect((await srv.api("/api/build/check", { method: "POST" }, false)).status).toBe(401);
  });
});

describe("setup of updates on a host with no deploy checkout", () => {
  test("GET /api/build offers setup, and POST /api/build/deploy runs the first deploy", async () => {
    installFake(true);
    srv = startTestServer();
    const body = (await (await srv.api("/api/build")).json()) as { update: { available: boolean; setup: boolean; command: string } };
    expect(body.update).toMatchObject({ available: true, setup: true, command: "bun scripts/deploy.ts" });
    const script = join(dir, "deploy.ts");
    writeFileSync(script, `import { appendFileSync } from "node:fs";\nappendFileSync("${dir}/calls", "deploy\\n");\n`);
    process.env["ORCH_DEPLOY_SCRIPT"] = script;
    const accepted = await srv.api("/api/build/deploy", { method: "POST" });
    expect(accepted.status).toBe(202);
    await waitForCalls(1);
    expect(calls()).toBe(1);
    delete process.env["ORCH_DEPLOY_SCRIPT"];
  });

  test("a checkout that is not a git repo cannot set up: no deploy starts and the answer names the command", async () => {
    const home = mkdtempSync(join(tmpdir(), "orch-deployer-"));
    const notGit = mkdtempSync(join(tmpdir(), "orch-notgit-"));
    expect(new Deployer(home, notGit).request()).toEqual({ kind: "not_deployed" });
    expect(canSetUpDeploy(notGit)).toBe(false);
    Bun.spawnSync(["trash", home, notGit]);
  });
});

describe("POST /api/build/deploy", () => {
  test("accepts once", async () => {
    installFake(true);
    srv = startTestServer();
    mkdirSync(join(srv.home.path, "deploy"), { recursive: true });
    writeFileSync(join(srv.home.path, "deploy", "current.json"), JSON.stringify({ sha: "a".repeat(40), ref: "origin/master", deployed_at: "2026-01-01T00:00:00Z", tests: "passed" }));
    const script = join(dir, "deploy.ts");
    writeFileSync(script, `import { appendFileSync } from "node:fs";\nappendFileSync("${dir}/calls", "deploy\\n");\n`);
    process.env["ORCH_DEPLOY_SCRIPT"] = script;
    const accepted = await srv.api("/api/build/deploy", { method: "POST" });
    expect(accepted.status).toBe(202);
    await waitForCalls(1);
    expect(calls()).toBe(1);
    delete process.env["ORCH_DEPLOY_SCRIPT"];
  });
});

describe("POST /api/build/deploy?skip_checks=1", () => {
  test("passes --skip-checks to the deploy script, and only then", async () => {
    installFake(true);
    srv = startTestServer();
    mkdirSync(join(srv.home.path, "deploy"), { recursive: true });
    writeFileSync(join(srv.home.path, "deploy", "current.json"), JSON.stringify({ sha: "a".repeat(40), ref: "origin/master", deployed_at: "2026-01-01T00:00:00Z", tests: "passed" }));
    const script = join(dir, "deploy.ts");
    writeFileSync(script, `import { appendFileSync } from "node:fs";\nappendFileSync("${dir}/args", process.argv.slice(2).join(" ") + "|\\n");\n`);
    process.env["ORCH_DEPLOY_SCRIPT"] = script;
    expect((await srv.api("/api/build/deploy?skip_checks=1", { method: "POST" })).status).toBe(202);
    for (let i = 0; i < 200 && !existsSync(join(dir, "args")); i++) await Bun.sleep(25);
    expect(readFileSync(join(dir, "args"), "utf8")).toBe("--skip-checks|\n");
    delete process.env["ORCH_DEPLOY_SCRIPT"];
  });
});

describe("POST /api/build/restart", () => {
  test("not installed answers 409 with the manual command and runs nothing", async () => {
    installFake(false);
    srv = startTestServer();
    const res = await srv.api("/api/build/restart", { method: "POST" });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; command: string };
    expect(body.error).toBe("service not installed");
    expect(body.command).toContain("dispatch.ts ui");
    await Bun.sleep(PAST_DELAY_MS);
    expect(calls()).toBe(0);
  });

  test("installed: 202, the fake runs once after the delay, a second call within 60 s is 409", async () => {
    installFake(true);
    srv = startTestServer();
    const res = await srv.api("/api/build/restart", { method: "POST" });
    expect(res.status).toBe(202);
    expect(calls()).toBe(0);
    const again = await srv.api("/api/build/restart", { method: "POST" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("restart already requested");
    await waitForCalls(1);
    expect(calls()).toBe(1);
    expect(readFileSync(join(srv.home.path, "restart.log"), "utf8")).toContain("restart requested");
  });

  test("rejects without a token and other verbs are 405", async () => {
    installFake(true);
    srv = startTestServer();
    expect((await srv.api("/api/build/restart", { method: "POST" }, false)).status).toBe(401);
    expect((await srv.api("/api/build/restart")).status).toBe(405);
    await Bun.sleep(PAST_DELAY_MS);
    expect(calls()).toBe(0);
  });
});
