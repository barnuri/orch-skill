import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { startTestServer } from "../../test-support/test-server";
import { InstallerRunner } from "./installer-runner";

const FAKE = resolve(import.meta.dir, "../../test-support/fake-installer.ts");
const TOKEN = "ghp_route_secret_token";
const base = mkdtempSync(join(tmpdir(), "orch-installer-routes-"));
writeFileSync(join(base, "token"), TOKEN);
const run = (mode: string) => ({ argv: [process.execPath, FAKE, mode], cwd: base });
const runner = new InstallerRunner({
  home: base,
  rolloutPaths: { path: join(base, "common", "owner.lock") },
  config: { dir: base, tokenFile: join(base, "token"), repo: "barnuri/agent-sandbox" },
  commands: { check: () => run("check"), info: () => run("info"), apply: () => run("apply") },
  platform: "win32",
});
let owner: ReturnType<typeof startTestServer>;
let guest: ReturnType<typeof startTestServer>;

beforeAll(() => {
  process.env.FAKE_INSTALLER_MODE = "ok";
  // The owner host has no agent-sandbox installed yet: visible() is false, owner() is true.
  owner = startTestServer({ sandboxAccess: { visible: async () => false, owner: async () => true }, sandboxInstaller: runner });
  guest = startTestServer({ sandboxAccess: { visible: async () => false, owner: async () => false }, sandboxInstaller: runner });
});
afterAll(() => {
  owner.stop();
  guest.stop();
  delete process.env.FAKE_INSTALLER_MODE;
});

const post = (path: string, body: unknown = {}): Promise<Response> =>
  owner.api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function waitIdle(): Promise<void> {
  for (let i = 0; i < 200 && runner.running; i += 1) await Bun.sleep(25);
}

describe("/api/sandbox/installer", () => {
  test("a host that is not the owner gets the plain 404 on every route", async () => {
    const calls = [
      guest.api("/api/sandbox/installer/status"),
      guest.api("/api/sandbox/installer/events"),
      guest.api("/api/sandbox/installer/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
      guest.api("/api/sandbox/installer/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ planId: "x" }) }),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(404);
    expect(runner.status().state).toBe("idle");
  });

  test("capabilities tell the owner it may install, even when the section is not visible yet", async () => {
    expect(await (await owner.api("/api/capabilities")).json()).toEqual({ sandbox: false, sandboxInstall: true });
    expect(await (await guest.api("/api/capabilities")).json()).toEqual({ sandbox: false, sandboxInstall: false });
  });

  test("the empty state, then check, then apply streams to the end", async () => {
    expect((await (await owner.api("/api/sandbox/installer/status")).json()).state).toBe("idle");
    const checked = await (await post("/api/sandbox/installer/check")).json();
    expect(checked.state).toBe("ready");
    expect(checked.plan.rows).toHaveLength(3);
    const applied = await post("/api/sandbox/installer/apply", { planId: checked.plan.id });
    expect(applied.status).toBe(202);
    const stream = await owner.api("/api/sandbox/installer/events?from=0");
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const text = await stream.text();
    expect(text).toContain('event: line\ndata: {"line":"installing WSL2"}');
    expect(text).toContain('"state":"done"');
    await waitIdle();
    expect((await (await owner.api("/api/sandbox/installer/status")).json()).state).toBe("done");
  });

  test("apply without the plan the owner saw is refused, and the body is validated", async () => {
    await post("/api/sandbox/installer/check");
    expect((await post("/api/sandbox/installer/apply", { planId: "stale" })).status).toBe(409);
    expect((await post("/api/sandbox/installer/apply", {})).status).toBe(400);
    expect((await post("/api/sandbox/installer/apply", { planId: "x", dir: "/etc" })).status).toBe(400);
  });

  test("a second apply while one runs answers 409 and no response carries the token", async () => {
    process.env.FAKE_INSTALLER_MODE = "slow";
    const checked = await (await post("/api/sandbox/installer/check")).json();
    const first = await post("/api/sandbox/installer/apply", { planId: checked.plan.id });
    const second = await post("/api/sandbox/installer/apply", { planId: checked.plan.id });
    expect(first.status).toBe(202);
    expect(second.status).toBe(409);
    const status = await (await owner.api("/api/sandbox/installer/status")).text();
    expect(status).not.toContain(TOKEN);
    await waitIdle();
    process.env.FAKE_INSTALLER_MODE = "ok";
  });
});
