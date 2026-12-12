import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { installerCommands } from "./installer-commands";
import { resolveInstallerConfig } from "./installer-config";
import { InstallerLock } from "./installer-lock";
import { needsResume, parsePlan } from "./plan-parser";

const WINDOWS_CHECK = [
  "== installation plan",
  "Dependency     Status   Version Minimum Action",
  "----------     ------   ------- ------- ------",
  "WSL2           missing  -       2.0     wsl --install --no-distribution",
  "Docker Desktop ok       4.31.0  4.30    none",
  "Helm           outdated 3.10.0  3.14    none; rerun with -Upgrade",
  "",
  "trailing text",
].join("\n");

describe("parsePlan", () => {
  test("cuts Windows rows at the header columns and keeps names with spaces", () => {
    const plan = parsePlan("win32", WINDOWS_CHECK, "NEXT STEP: Run .\\install.ps1 -InstallDeps -Yes", "check");
    expect(plan.rows.map((row) => [row.name, row.status, row.action])).toEqual([
      ["WSL2", "missing", "wsl --install --no-distribution"],
      ["Docker Desktop", "present", "none"],
      ["Helm", "outdated", "none; rerun with -Upgrade"],
    ]);
    expect(plan.nextStep).toBe("Run .\\install.ps1 -InstallDeps -Yes");
    expect(plan.upToDate).toBe(false);
  });

  test("a table with everything ok is up to date", () => {
    const table = "Dependency Status Version Minimum Action\nGit        ok     2.45    2.40    none\n";
    const plan = parsePlan("win32", table, "", "check");
    expect(plan.upToDate).toBe(true);
    expect(plan.nextStep).toBe("Nothing to install.");
  });

  test("macOS and Linux: each dry-run command is a step", () => {
    const plan = parsePlan("darwin", "Warning: x\nminikube start --profile minikube\nhelm upgrade --install agent-sandbox\n", "", "check");
    expect(plan.rows).toHaveLength(2);
    expect(plan.nextStep).toBe("Apply the plan: 2 steps to run.");
  });

  test("the plan id changes when the plan changes", () => {
    const a = parsePlan("win32", WINDOWS_CHECK, "", "check");
    const b = parsePlan("win32", WINDOWS_CHECK.replace("missing", "ok     "), "", "check");
    expect(a.id).not.toBe(b.id);
    expect(a.id).toBe(parsePlan("win32", WINDOWS_CHECK, "", "check").id);
  });

  test("output without a table gives no rows", () => {
    expect(parsePlan("win32", "boom", "", "check").rows).toEqual([]);
  });
});

describe("needsResume", () => {
  test("detects the reboot and rerun messages", () => {
    expect(needsResume("Reboot needed after the WSL2 step. Restart Windows, then rerun the same command.")).toBe(true);
    expect(needsResume("state: needs-reboot")).toBe(true);
    expect(needsResume("all done")).toBe(false);
  });
});

describe("installerCommands", () => {
  const dir = join(tmpdir(), "agent-sandbox");
  test("Windows: check is -InstallDeps -WhatIf -Yes, apply is -InstallDeps -Yes, both through powershell -File", () => {
    const commands = installerCommands("win32", dir, "bun", { SystemRoot: "C:\\Windows" });
    const check = commands.check().argv;
    const apply = commands.apply().argv;
    expect(check.slice(-3)).toEqual(["-InstallDeps", "-WhatIf", "-Yes"]);
    expect(apply.slice(-2)).toEqual(["-InstallDeps", "-Yes"]);
    expect(check).toContain(join(dir, "scripts", "windows", "install.ps1"));
    expect(check[0]).toContain("powershell.exe");
    expect(commands.info()?.argv).toContain(join(dir, "scripts", "windows", "info.ps1"));
  });

  test("macOS and Linux: bootstrap --dry-run checks, the same script without the flag applies", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const commands = installerCommands(platform, dir, "bun");
      expect(commands.check().argv).toEqual(["bun", join(dir, "scripts", "bootstrap.ts"), "--dry-run"]);
      expect(commands.apply().argv).toEqual(["bun", join(dir, "scripts", "bootstrap.ts")]);
      expect(commands.info()).toBeNull();
    }
  });
});

describe("resolveInstallerConfig", () => {
  test("the path comes from the environment, then the home file, and must be absolute", () => {
    const home = mkdtempSync(join(tmpdir(), "orch-cfg-"));
    const abs = join(home, "repo");
    expect(resolveInstallerConfig(home, { ORCH_SANDBOX_INSTALLER_DIR: abs }).dir).toBe(abs);
    writeFileSync(join(home, "sandbox-installer-dir"), `${abs}-file\n`);
    expect(resolveInstallerConfig(home, {}).dir).toBe(`${abs}-file`);
    expect(resolveInstallerConfig(home, { ORCH_SANDBOX_INSTALLER_DIR: "relative/path" }).dir).not.toBe("relative/path");
    expect(resolveInstallerConfig(home, { ORCH_SANDBOX_GITHUB_TOKEN_FILE: join(home, "t") }).tokenFile).toBe(join(home, "t"));
  });
});

describe("InstallerLock", () => {
  test("one holder at a time, a dead owner is taken over", () => {
    const file = join(mkdtempSync(join(tmpdir(), "orch-lock-")), "lock");
    const first = new InstallerLock(file);
    expect(first.acquire()).toBe(true);
    expect(first.acquire()).toBe(false);
    first.release();
    writeFileSync(file, "999999999");
    expect(new InstallerLock(file).acquire()).toBe(true);
    writeFileSync(file, String(process.ppid));
    expect(new InstallerLock(file).acquire()).toBe(false);
  });
});
