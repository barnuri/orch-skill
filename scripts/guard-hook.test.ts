import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { REAL_ORCH_HOME } from "./lib/util.ts";
import { findWipe } from "./guard-hook.ts";

const real = "/u/x/.harness-orch";
const env = { HOME: "/u/x", HARNESS_ORCH_HOME: real } as Record<string, string>;
const f = (c: string, e = env) => findWipe(c, e, real);

describe("guard hook", () => {
  test("blocks direct, ~, var and glob targets", () => {
    for (const c of ["trash /u/x/.harness-orch", "rm -rf ~/.harness-orch/", "trash $HARNESS_ORCH_HOME", 'rm -rf "${HARNESS_ORCH_HOME}"',
      "cd /tmp && mv ~/.harness-orch /tmp/x", "rm -rf ~/.harness-or*", "rm -rf /u/x", "FOO=1 sudo rm -r ~"]) {
      expect(f(c)).not.toBeNull();
    }
  });
  test("allows temp homes and paths inside the state dir", () => {
    const tmp = mkdtempSync(join(tmpdir(), "hook-"));
    expect(f(`trash ${tmp}`)).toBeNull();
    expect(f("trash $HARNESS_ORCH_HOME", { ...env, HARNESS_ORCH_HOME: tmp })).toBeNull();
    expect(f("rm ~/.harness-orch/runs/a/x.log")).toBeNull();
    expect(f("mv /tmp/a ~/.harness-orch/in")).toBeNull();
    expect(f("ls ~/.harness-orch")).toBeNull();
  });
  test("blocks absolute paths to top-level subdirectories of the state dir", () => {
    for (const c of ["rm -rf /u/x/.harness-orch/runs", "rm -rf /u/x/.harness-orch/runs/", "trash /u/x/.harness-orch/jobs", "rm -r ~/.harness-orch/runs", "rm /u/x/.harness-orch/profiles.json"]) {
      expect(f(c)).not.toBeNull();
    }
    expect(f("rm -rf /u/x/.harness-orch/runs/20261221-abc")).toBeNull();
  });
  test("allows a temp home named .harness-orch and its subdirs", () => {
    const t = mkdtempSync(join(tmpdir(), "hook-")) + "/.harness-orch";
    expect(f(`rm -rf ${t}`)).toBeNull();
    expect(f(`rm -rf ${t}/runs`)).toBeNull();
  });
  test("blocks recursive rm inside one run or job", () => {
    for (const c of ["rm -rf ~/.harness-orch/runs/a/out", "rm -r /u/x/.harness-orch/jobs/j/log", "rm -fR $HARNESS_ORCH_HOME/runs/a/out/n",
      "rm --recursive ~/.harness-orch/runs/a/*", "rm ~/.harness-orch/runs/a/out -r"]) {
      expect(f(c)).not.toBeNull();
    }
    for (const c of ["rm -rf ~/.harness-orch/runs/a", "rm -f ~/.harness-orch/runs/a/x.log", "rm -rf ~/.harness-orch/cache/a/b", "rm -rf /tmp/runs/a/b"]) {
      expect(f(c)).toBeNull();
    }
  });
  test("confirm env overrides", () => {
    expect(f("trash ~/.harness-orch", { ...env, ORCH_CONFIRM_REAL_HOME_WIPE: "1" })).toBeNull();
  });
  test("CLI exits 2 for a blocked hook payload and 0 otherwise (temp HOME)", async () => {
    const h = mkdtempSync(join(tmpdir(), "hook-home-"));
    const run = async (command: string) => {
      const p = Bun.spawn(["bun", join(import.meta.dir, "guard-hook.ts")], { stdin: new Blob([JSON.stringify({ tool_input: { command } })]), stderr: "pipe", env: { ...process.env, HARNESS_ORCH_HOME: h } });
      return p.exited;
    };
    expect(await run(`trash ${REAL_ORCH_HOME}`)).toBe(2);
    expect(await run(`echo ok`)).toBe(0);
  });
});
