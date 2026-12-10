import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { autoCleanup, fakeBin, orch, pathWithout, seedHome } from "../helpers";

autoCleanup();
setDefaultTimeout(120_000);

const joined = (value: string) => value.trim().split("\n").filter(Boolean).join(" ");

describe("Antigravity adapter", () => {
  test("missing agy returns the contract exit code", () => {
    const result = orch(seedHome(), { ORCH_BIN_DIRS: "", PATH: pathWithout("agy") })("run", "antigravity", "hi");
    expect(result.rc).toBe(127);
    expect(result.err).toContain("agy not found on PATH");
  });

  test("node dispatch accepts the adapter", async () => {
    const { VALID_HARNESSES } = await import("../../core/commands/dispatch.ts");
    expect(VALID_HARNESSES).toContain("antigravity");
  });

  test("runs the harness-native headless CLI and preserves pass-through argv", () => {
    const bin = fakeBin({ agy: `printf '%s\n' "$@"` });
    const run = orch(seedHome(), { PATH: `${bin}:${process.env.PATH}` });
    expect(joined(run("run", "antigravity", "fix it", "--print-timeout", "60").out))
      .toBe("-p fix it --output-format json --print-timeout 60");
  });

  test("profile models become Antigravity CLI model arguments", async () => {
    const home = seedHome();
    const profiles = join(home, "profiles.json");
    const doc = await Bun.file(profiles).json();
    doc.profiles.antigravity = { harness: "antigravity", model: "antigravity-gemini", allowed_models: ["antigravity-gemini"], flags: [], env: {}, auth: [] };
    doc.models["antigravity-gemini"] = { slug: "gemini-3-pro", harnesses: ["antigravity"], description: "test" };
    await Bun.write(profiles, JSON.stringify(doc));
    const bin = fakeBin({ agy: `printf '%s\n' "$@"` });
    const run = orch(home, { PATH: `${bin}:${process.env.PATH}` });
    expect(joined(run("run", "--profile", "antigravity", "fix it").out))
      .toBe("-p fix it --output-format json --model gemini-3-pro");
  });

  test("harness registry reports agy as wired", async () => {
    const { harnessListJson } = await import("../../core/adapters/harness.ts");
    const result = await harnessListJson({ ORCH_BIN_DIRS: "", PATH: "" });
    const item = result.harnesses.find((harness: { id: string }) => harness.id === "antigravity");
    expect(item).toMatchObject({ binary: "agy", wired: true });
  });
});
