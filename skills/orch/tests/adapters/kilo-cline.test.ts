import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { autoCleanup, fakeBin, orch, pathWithout, seedHome } from "../helpers";
import { join } from "node:path";

autoCleanup();
setDefaultTimeout(120_000);

const joined = (value: string) => value.trim().split("\n").filter(Boolean).join(" ");

describe("Kilo and Cline adapters", () => {
  test("missing binaries return the contract exit code", () => {
    for (const name of ["kilo", "cline"]) {
      const result = orch(seedHome(), { ORCH_BIN_DIRS: "", PATH: pathWithout(name) })("run", name, "hi");
      expect(result.rc).toBe(127);
      expect(result.err).toContain(`${name} not found on PATH`);
    }
  });

  test("node dispatch accepts each adapter", async () => {
    const { VALID_HARNESSES } = await import("../../core/commands/dispatch.ts");
    expect(VALID_HARNESSES).toEqual(expect.arrayContaining(["kilo", "cline"]));
  });

  test("uses each headless CLI and preserves pass-through argv", () => {
    const bin = fakeBin({
      kilo: `printf '%s\n' "$@"`,
      cline: `printf '%s\n' "$@"`,
    });
    const run = orch(seedHome(), { PATH: `${bin}:${process.env.PATH}` });
    expect(joined(run("run", "kilo", "fix it", "--model", "free").out)).toBe("run --auto fix it --model free");
    expect(joined(run("run", "cline", "fix it", "-m", "free").out)).toBe("--json --auto-approve true fix it -m free");
  });

  test("profile models become explicit CLI model arguments", async () => {
    const home = seedHome();
    const profiles = pathsFor(home);
    const doc = await Bun.file(profiles).json();
    doc.profiles.kilo = { harness: "kilo", model: "kilo-free", allowed_models: ["kilo-free"], flags: [], env: {}, auth: [] };
    doc.profiles.cline = { harness: "cline", model: "cline-free", allowed_models: ["cline-free"], flags: [], env: {}, auth: [] };
    doc.models["kilo-free"] = { slug: "kilo/free", harnesses: ["kilo"], description: "test" };
    doc.models["cline-free"] = { slug: "cline/free", harnesses: ["cline"], description: "test" };
    await Bun.write(profiles, JSON.stringify(doc));
    const bin = fakeBin({ kilo: `printf '%s\n' "$@"`, cline: `printf '%s\n' "$@"` });
    const run = orch(home, { PATH: `${bin}:${process.env.PATH}` });
    expect(joined(run("run", "--profile", "kilo", "fix it").out)).toBe("run --auto fix it --model kilo/free");
    expect(joined(run("run", "--profile", "cline", "fix it").out)).toBe("--json --auto-approve true fix it --model cline/free");
  });

  test("harness registry reports Kilo and Cline as wired", async () => {
    const { harnessListJson } = await import("../../core/adapters/harness.ts");
    const result = await harnessListJson({ ORCH_BIN_DIRS: "", PATH: "" });
    const names = result.harnesses.map((item: { id: string }) => item.id);
    expect(names).toEqual(expect.arrayContaining(["kilo", "cline"]));
    expect(result.harnesses.filter((item: { id: string }) => item.id === "kilo" || item.id === "cline").every((item: { wired: boolean }) => item.wired)).toBeTrue();
  });
});

function pathsFor(home: string): string {
  return join(home, "profiles.json");
}
