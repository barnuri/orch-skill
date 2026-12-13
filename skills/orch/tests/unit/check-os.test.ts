import { describe, expect, test } from "bun:test";
import { checkOs, describePlan, hostOs, isKnownFlake, planChecks } from "../../../../scripts/lib/check-os.ts";

const run = (name: string, status = "completed", conclusion = "success") => ({ name, status, conclusion });

describe("checkOs", () => {
  test("maps names and matrix labels to an OS", () => {
    expect(checkOs("windows")).toBe("windows");
    expect(checkOs("test (windows-latest, 20)")).toBe("windows");
    expect(checkOs("build (macos-14)")).toBe("macos");
    expect(checkOs("build (aarch64-apple-darwin)")).toBe("macos");
    expect(checkOs("unit / ubuntu-latest")).toBe("linux");
    expect(checkOs("linux-arm")).toBe("linux");
  });
  test("a name with no OS word, or with two, is neutral", () => {
    for (const n of ["check", "lint", "docker-smoke", "windows+linux", "ubuntu / windows-latest"]) expect(checkOs(n)).toBe("any");
  });
  test("does not read an OS out of a longer word", () => {
    expect(checkOs("darwinian")).toBe("any");
    expect(checkOs("wind-tunnel")).toBe("any");
  });
  test("the override wins, case-insensitive, and ignores a bad value", () => {
    expect(checkOs("e2e-win-box", { "E2E-WIN-BOX": "windows" })).toBe("windows");
    expect(checkOs("windows", { windows: "any" })).toBe("any");
    expect(checkOs("windows", { windows: "beos" })).toBe("windows");
  });
  test("hostOs", () => {
    expect([hostOs("win32"), hostOs("darwin"), hostOs("linux"), hostOs("freebsd")]).toEqual(["windows", "macos", "linux", "linux"]);
  });
});

describe("planChecks", () => {
  const runs = [run("check"), run("windows", "completed", "failure"), run("docker-smoke"), run("macos-arm", "in_progress", "")];
  test("macOS ignores the failed Windows job and waits for macOS and neutral jobs", () => {
    const p = planChecks(runs, "macos");
    expect(p.waited).toEqual(["check", "docker-smoke", "macos-arm"]);
    expect(p.ignored).toEqual([{ name: "windows", reason: "windows check, this host is macos" }]);
    expect(p.failed).toEqual([]);
    expect(p.pending).toEqual(["macos-arm"]);
  });
  test("Windows fails on its own job and ignores the macOS one", () => {
    const p = planChecks(runs, "windows");
    expect(p.failed).toEqual(["windows=failure"]);
    expect(p.ignored.map((i) => i.name)).toEqual(["macos-arm"]);
  });
  test("skipped and neutral conclusions pass", () => {
    expect(planChecks([run("a", "completed", "skipped"), run("b", "completed", "neutral")], "linux").failed).toEqual([]);
  });
  test("describePlan names waited, ignored, failed and waiting", () => {
    const t = describePlan(planChecks(runs, "macos"));
    expect(t).toContain("waited for check, docker-smoke, macos-arm");
    expect(t).toContain("ignored windows (windows check, this host is macos)");
    expect(t).toContain("waiting for macos-arm");
  });
});

describe("isKnownFlake", () => {
  test("needs the flake name and a timeout", () => {
    expect(isKnownFlake("=== unit/usage-report TIMEOUT 180s ===", ["usage-report"])).toBe(true);
    expect(isKnownFlake("unit/usage-report failed: 1 != 2", ["usage-report"])).toBe(false);
    expect(isKnownFlake("other TIMEOUT", ["usage-report"])).toBe(false);
  });
});
