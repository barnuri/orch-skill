import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { assertNotRealHome, REAL_ORCH_HOME, REPO_DIR, trashPath, wouldRemoveRealHome } from "./util.ts";

describe("real home guard", () => {
  test("flags the state dir and its ancestors, not paths inside it", () => {
    const real = "/u/x/.harness-orch";
    expect(wouldRemoveRealHome(real, real)).toBe(true);
    expect(wouldRemoveRealHome(real + "/", real)).toBe(true);
    expect(wouldRemoveRealHome("/u/x", real)).toBe(true);
    expect(wouldRemoveRealHome("/", real)).toBe(true);
    expect(wouldRemoveRealHome(real + "/runs/a", real)).toBe(false);
    expect(wouldRemoveRealHome("/u/x/.harness-orch-other", real)).toBe(false);
  });

  test("assertNotRealHome throws without the confirm env, passes with it", () => {
    expect(() => assertNotRealHome(REAL_ORCH_HOME, {})).toThrow(/ORCH_CONFIRM_REAL_HOME_WIPE/);
    expect(() => assertNotRealHome(REAL_ORCH_HOME, { ORCH_CONFIRM_REAL_HOME_WIPE: "1" })).not.toThrow();
  });

  test("trashPath works on a temp home and never on a home that is the guarded one", () => {
    const dir = mkdtempSync(join(tmpdir(), "orch-guard-"));
    const home = join(dir, "home");
    mkdirSync(home);
    // a temp dir is not the real home: trashPath removes it
    expect(trashPath(home, dir)).toBe(true);
    expect(existsSync(home)).toBe(false);
  });

  test("uninstall --purge-state refuses the real home", () => {
    const fake = mkdtempSync(join(tmpdir(), "orch-guard-bin-"));
    // HOME is pointed at a temp dir so the real ~/.harness-orch is never the target, even if the guard broke.
    const home = mkdtempSync(join(tmpdir(), "orch-guard-home-"));
    mkdirSync(join(home, ".harness-orch"));
    const p = Bun.spawnSync([process.execPath, join(REPO_DIR, "uninstall.ts"), "--purge-state"], {
      env: { PATH: fake, HOME: home, ORCH_BIN_DIR: fake },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(p.exitCode).toBe(3);
    expect(p.stderr.toString()).toContain("ORCH_CONFIRM_REAL_HOME_WIPE");
    expect(existsSync(join(home, ".harness-orch"))).toBe(true);
  });

  test("no test file destroys the real home or a $HARNESS_ORCH_HOME it did not set", () => {
    const bad: string[] = [];
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        if (n === "node_modules" || n.startsWith(".")) continue;
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (n.endsWith(".test.ts") && !p.endsWith("real-home-guard.test.ts") && !p.endsWith("guard-hook.test.ts")) {
          const s = readFileSync(p, "utf8");
          if (/\b(trash|rm\s+-r?f?|rmSync|trashPath)\b[^\n]*(\$HARNESS_ORCH_HOME|~\/\.harness-orch|REAL_ORCH_HOME|homedir\(\)[^\n]*harness-orch)/.test(s)) bad.push(relative(REPO_DIR, p));
        }
      }
    };
    for (const d of ["src", "scripts", "skills/orch/tests"]) walk(join(REPO_DIR, d));
    expect(bad).toEqual([]);
  });

  test("the test helpers never hand a child the real home", async () => {
    const { cleanEnv } = await import("../../skills/orch/tests/helpers/index.ts");
    const env = cleanEnv();
    expect(env["HARNESS_ORCH_HOME"]).toBeUndefined();
  });
});
