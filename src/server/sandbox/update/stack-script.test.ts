import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BunStackScript, SAFE_DIRECTORY_ENV } from "./stack-script";
import { WindowsMinikubeKey } from "./windows-minikube-key";
import { ownerPaths } from "./owner-paths";
import { rolloutChildEnv } from "./rollout-child-env";
import { UpdateOwnerLock } from "./update-owner-lock";

const config = (dir: string) => ({ dir, tokenFile: join(dir, "none"), repo: "barnuri/agent-sandbox" });

describe("rollout child lease", () => {
  test("inherited lease keys are stripped without changing the caller", () => {
    const source = { SANDBOX_PARENT_OWNER: "old", Sandbox_Parent_Owner: "other", KEEP: "yes" };
    expect(rolloutChildEnv(source)).toEqual({ KEEP: "yes" });
    expect(source.SANDBOX_PARENT_OWNER).toBe("old");
  });

  test("only Windows apply receives the exact held body; old CLI stays under the parent lock", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "apply-lease-")));
    const path = join(dir, "machine", "owner.lock");
    const owner = new UpdateOwnerLock(ownerPaths(dir, "win32", path, dir));
    const inherited = process.env.SANDBOX_PARENT_OWNER;
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, "scripts", "update-stack.ts"), `
      import { writeFileSync } from "node:fs";
      if (process.argv[2] !== "apply") process.exit(1);
      writeFileSync("received", process.env.SANDBOX_PARENT_OWNER ?? "absent");
    `);
    const apply = (platform: NodeJS.Platform) => new BunStackScript({
      config: config(dir), orchSkillDir: dir, llmHubDir: null, platform,
      minikubeKey: new WindowsMinikubeKey(dir, "linux"),
    }).apply({ confirmRunningTasks: false }, () => {}, owner);
    const received = join(dir, "received");
    await expect(apply("win32")).rejects.toThrow("no longer held");
    expect(existsSync(received)).toBe(false);
    expect(owner.acquire()).toBe(true);
    const first = readFileSync(path, "utf8");
    expect((await apply("win32")).code).toBe(0);
    expect(readFileSync(received, "utf8")).toBe(first);
    expect(readFileSync(path, "utf8")).toBe(first);
    expect(process.env.SANDBOX_PARENT_OWNER).toBe(inherited);
    expect((await apply("linux")).code).toBe(0);
    expect(readFileSync(received, "utf8")).toBe("absent");
    owner.release();
    expect(owner.acquire()).toBe(true);
    const second = owner.parentOwner();
    expect(JSON.parse(second).id).not.toBe(JSON.parse(first).id);
    const changed = JSON.stringify({ ...JSON.parse(second), host: "other" });
    writeFileSync(path, changed);
    await expect(apply("win32")).rejects.toThrow("no longer held");
    owner.release();
    expect(readFileSync(path, "utf8")).toBe(changed);
  });
});

describe("BunStackScript start checks", () => {
  test("a missing checkout names the file that sets its path", async () => {
    const script = new BunStackScript({ config: config(join(tmpdir(), "no-such-checkout")), orchSkillDir: tmpdir(), llmHubDir: null, minikubeKey: new WindowsMinikubeKey(tmpdir(), "linux") });
    await expect(script.plan()).rejects.toThrow("sandbox-installer-dir");
  });
  test("an unreadable minikube key stops the update with the icacls fix", async () => {
    const home = mkdtempSync(join(tmpdir(), "mk-"));
    const key = { problem: () => "Access is denied. Run once: icacls fix" } as unknown as WindowsMinikubeKey;
    const script = new BunStackScript({ config: config(home), orchSkillDir: home, llmHubDir: null, minikubeKey: key });
    await expect(script.plan()).rejects.toThrow("icacls");
  });
});

describe("SAFE_DIRECTORY_ENV", () => {
  test("accepts every checkout through git's environment config", () => {
    expect(SAFE_DIRECTORY_ENV).toEqual({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" });
  });
  test("git honours it for a repository owned by someone else", () => {
    const dir = mkdtempSync(join(tmpdir(), "safe-"));
    const run = (args: string[]) => Bun.spawnSync(["git", "-C", dir, ...args], { env: { ...process.env, ...SAFE_DIRECTORY_ENV } });
    expect(run(["init", "-q"]).exitCode).toBe(0);
    expect(run(["rev-parse", "--git-dir"]).exitCode).toBe(0);
  });
});
