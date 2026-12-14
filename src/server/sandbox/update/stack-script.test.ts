import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BunStackScript, SAFE_DIRECTORY_ENV } from "./stack-script";
import { WindowsMinikubeKey } from "./windows-minikube-key";

const config = (dir: string) => ({ dir, tokenFile: join(dir, "none"), repo: "barnuri/agent-sandbox" });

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
