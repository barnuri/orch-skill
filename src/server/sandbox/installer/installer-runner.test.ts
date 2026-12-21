import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { InstallStatus } from "../../../shared/dto/sandbox-install";
import type { InstallerCommands } from "./installer-commands";
import { UpdateOwnerLock } from "../update/update-owner-lock";
import { InstallerBusyError, InstallerPlanError, InstallerRunner, RESUME_MESSAGE } from "./installer-runner";

const FAKE = resolve(import.meta.dir, "../../test-support/fake-installer.ts");
const TOKEN = "ghp_test_secret_token_value";
const roots: string[] = [];

function fakeCommands(dir: string): InstallerCommands {
  const run = (mode: string) => ({ argv: [process.execPath, FAKE, mode], cwd: dir });
  return { check: () => run("check"), info: () => run("info"), apply: () => run("apply") };
}

function setup(mode: string, extra: Record<string, string> = {}): { runner: InstallerRunner; home: string } {
  const home = mkdtempSync(join(tmpdir(), "orch-installer-"));
  roots.push(home);
  const tokenFile = join(home, "token");
  writeFileSync(tokenFile, `${TOKEN}\n`);
  Object.assign(process.env, { FAKE_INSTALLER_MODE: mode, ...extra });
  const runner = new InstallerRunner({
    home,
    config: { dir: home, tokenFile, repo: "barnuri/agent-sandbox" },
    rolloutPaths: { path: join(home, "common", "owner.lock") },
    commands: fakeCommands(home),
    platform: "win32",
  });
  return { runner, home };
}

async function settle(runner: InstallerRunner): Promise<InstallStatus> {
  for (let i = 0; i < 200 && runner.running; i += 1) await Bun.sleep(25);
  return runner.status();
}

afterAll(() => {
  for (const key of ["FAKE_INSTALLER_MODE", "FAKE_INSTALLER_ECHO_TOKEN", "FAKE_INSTALLER_COUNT_FILE"]) delete process.env[key];
});

describe("InstallerRunner", () => {
  test("starts empty", () => {
    const { runner } = setup("ok");
    expect(runner.status()).toMatchObject({ state: "idle", plan: null, lines: [], lineCount: 0 });
  });

  test("check shows the plan and installs nothing", async () => {
    const count = join(tmpdir(), `orch-count-${Date.now()}`);
    const { runner } = setup("ok", { FAKE_INSTALLER_COUNT_FILE: count });
    const status = await runner.check();
    expect(status.state).toBe("ready");
    expect(status.plan?.rows.map((row) => row.name)).toEqual(["WSL2", "Docker Desktop", "Helm"]);
    expect(status.plan?.nextStep).toContain("-InstallDeps -Yes");
    expect(() => readFileSync(count)).toThrow();
  });

  test("apply refuses without a matching plan id", async () => {
    const { runner } = setup("ok");
    expect(() => runner.apply("anything")).toThrow(InstallerPlanError);
    await runner.check();
    expect(() => runner.apply("wrong-id")).toThrow(InstallerPlanError);
  });

  test("apply runs the installer, streams lines and ends done", async () => {
    const { runner } = setup("ok");
    const plan = (await runner.check()).plan;
    const seen: number[] = [];
    runner.subscribe(() => seen.push(runner.status().lineCount));
    runner.apply(plan?.id ?? "");
    const done = await settle(runner);
    expect(done).toMatchObject({ state: "done", exitCode: 0 });
    expect(done.lines).toEqual(["installing WSL2", "installing Helm", "done"]);
    expect(seen.length).toBeGreaterThan(2);
    expect(runner.linesFrom(2)).toEqual({ lines: ["done"], next: 3 });
  });

  test("a failed install shows the exit code and can be applied again", async () => {
    const { runner } = setup("fail");
    const plan = (await runner.check()).plan;
    runner.apply(plan?.id ?? "");
    const failed = await settle(runner);
    expect(failed.state).toBe("failed");
    expect(failed.exitCode).toBe(3);
    expect(failed.lines).toContain("winget failed for Helm");
    expect(() => runner.apply(plan?.id ?? "")).not.toThrow();
    await settle(runner);
  });

  test("a reboot request ends in resume with the run-again message", async () => {
    const { runner } = setup("reboot");
    const plan = (await runner.check()).plan;
    runner.apply(plan?.id ?? "");
    const status = await settle(runner);
    expect(status.state).toBe("resume");
    expect(status.message).toBe(RESUME_MESSAGE);
  });

  test("a rollout blocks Windows apply but not the plan check", async () => {
    const { runner, home } = setup("ok");
    const owner = new UpdateOwnerLock(join(home, "common", "owner.lock"));
    expect(owner.acquire()).toBe(true);
    const plan = (await runner.check()).plan;
    expect(() => runner.apply(plan?.id ?? "")).toThrow(InstallerBusyError);
    owner.release();
    runner.apply(plan?.id ?? "");
    expect(owner.inspect().state).toBe("live");
    await settle(runner);
    expect(owner.inspect().state).toBe("free");
  });

  test("only one install at a time", async () => {
    const { runner, home } = setup("slow");
    const plan = (await runner.check()).plan;
    runner.apply(plan?.id ?? "");
    expect(runner.status().state).toBe("running");
    expect(() => runner.apply(plan?.id ?? "")).toThrow(InstallerBusyError);
    await expect(runner.check()).rejects.toThrow(InstallerBusyError);
    // another orch server process on the same home holds the lock file
    writeFileSync(join(home, "sandbox-installer", "lock"), String(process.ppid));
    const second = new InstallerRunner({ home, config: { dir: home, tokenFile: join(home, "token"), repo: "r" }, commands: fakeCommands(home), platform: "win32" });
    await expect(second.check()).rejects.toThrow(InstallerBusyError);
    writeFileSync(join(home, "sandbox-installer", "lock"), String(process.pid));
    await settle(runner);
  });

  test("the token reaches the installer as GH_TOKEN but never the output or the saved state", async () => {
    const { runner, home } = setup("ok", { FAKE_INSTALLER_ECHO_TOKEN: "1" });
    const plan = (await runner.check()).plan;
    runner.apply(plan?.id ?? "");
    const done = await settle(runner);
    expect(done.lines).toContain("token is ***");
    expect(JSON.stringify(done)).not.toContain(TOKEN);
    expect(readFileSync(join(home, "sandbox-installer", "state.json"), "utf8")).not.toContain(TOKEN);
  });

  test("a run that died with the server shows resume after a restart", async () => {
    const { runner, home } = setup("slow");
    const plan = (await runner.check()).plan;
    runner.apply(plan?.id ?? "");
    const restarted = new InstallerRunner({ home, config: { dir: home, tokenFile: join(home, "token"), repo: "r" }, commands: fakeCommands(home), platform: "win32" });
    expect(restarted.status()).toMatchObject({ state: "resume", message: RESUME_MESSAGE });
    await settle(runner);
  });

  test("a missing installer repo is fetched first, then installed", async () => {
    const home = mkdtempSync(join(tmpdir(), "orch-installer-"));
    roots.push(home);
    const dir = join(home, "not-yet");
    process.env.FAKE_INSTALLER_MODE = "ok";
    const runner = new InstallerRunner({
      home,
      config: { dir, tokenFile: join(home, "none"), repo: "barnuri/agent-sandbox" },
      commands: fakeCommands(dir),
      rolloutPaths: { path: join(home, "common", "owner.lock") },
      platform: "win32",
      clone: () => ({ argv: [process.execPath, "-e", `require("node:fs").mkdirSync(${JSON.stringify(dir)}); console.log("cloned")`], cwd: home }),
    });
    const checked = await runner.check();
    expect(checked.plan?.rows[0]?.name).toBe("installer repo");
    runner.apply(checked.plan?.id ?? "");
    const done = await settle(runner);
    expect(done.state).toBe("done");
    expect(done.lines[0]).toBe("cloned");
  });
});

describe("InstallerRunner stack probe", () => {
  test("check reads an installed stack from the cluster instead of listing install steps as missing", async () => {
    const home = mkdtempSync(join(tmpdir(), "orch-installer-"));
    roots.push(home);
    const runner = new InstallerRunner({
      home,
      config: { dir: join(home, "no-repo"), tokenFile: join(home, "token"), repo: "barnuri/agent-sandbox" },
      commands: fakeCommands(home),
      platform: "darwin",
      probe: async () => [{ name: "Helm release agent-sandbox", status: "present", detail: "deployed, revision 34", action: "none" }],
    });
    const status = await runner.check();
    expect(status.state).toBe("ready");
    expect(status.plan?.upToDate).toBe(true);
    expect(status.plan?.rows.map((row) => row.status)).toEqual(["present"]);
  });

  test("a stack that is not fully present falls back to the installer plan", async () => {
    const home = mkdtempSync(join(tmpdir(), "orch-installer-"));
    roots.push(home);
    const runner = new InstallerRunner({
      home,
      config: { dir: join(home, "no-repo"), tokenFile: join(home, "token"), repo: "barnuri/agent-sandbox" },
      commands: fakeCommands(home),
      platform: "darwin",
      probe: async () => [{ name: "Cluster", status: "outdated", detail: "0/1 nodes ready", action: "none" }],
    });
    expect((await runner.check()).plan?.id).toBe("fetch-installer");
  });
});
