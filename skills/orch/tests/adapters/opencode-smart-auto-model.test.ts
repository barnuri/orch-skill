import { test, expect } from "bun:test";
import { join } from "node:path";
import { orch, seedHome, fakeBin, autoCleanup, readJson, editJson } from "../helpers";
autoCleanup();

// 2026-12-13: 225 nodes died because opencode got the bare catalog key "hub-free-auto".
test("opencode-smart-auto passes <provider>/<model> to opencode, never a bare catalog key", () => {
  const home = seedHome();
  const doc = readJson(join(home, "profiles.json"));
  const prof = doc.profiles["opencode-smart-auto"];
  expect(prof?.harness).toBe("opencode");
  editJson(join(home, "profiles.json"), (p: any) => {
    p.models["hub-free-auto"] ??= { slug: "free/auto", harnesses: ["opencode"], description: "x" };
    p.profiles["opencode-smart-auto"].model = "hub-free-auto";
    delete p.profiles["opencode-smart-auto"].env?.OPENCODE_CONFIG_CONTENT;
  });
  const sh = fakeBin({ opencode: `printf "%s\\n" "$@"` });
  const o = orch(home, { PATH: `${sh}:${process.env.PATH}`, LLM_HUB_URL: "http://127.0.0.1:9", LLM_HUB_V1_URL: "http://127.0.0.1:9/v1" });
  const r = o("run", "--profile", "opencode-smart-auto", "do it"); const argv = r.out.split("\n").filter(Boolean);
  const i = argv.findIndex((a) => a === "-m" || a === "--model");
  expect(i).toBeGreaterThanOrEqual(0);
  const model = argv[i + 1]!;
  expect(model).not.toBe("hub-free-auto");
  expect(model).toBe("llm-hub/free/auto");
}, 60000);

test("a missing hub alias fails before run or start, but an explicit native model wins", () => {
  const home = seedHome();
  editJson(join(home, "profiles.json"), (p) => {
    delete p.models["hub-free-auto"];
    p.models.stale = { slug: "hub-free-auto", harnesses: ["opencode"] };
    p.profiles["opencode-smart-auto"].model = "hub-free-auto";
  });
  const bin = fakeBin({ opencode: `echo launched "$@"` });
  const call = orch(home, { PATH: `${bin}:${process.env.PATH}`, LLM_HUB_URL: "http://127.0.0.1:9" });
  for (const verb of ["run", "start"]) {
    const result = call(verb, "--profile", "opencode-smart-auto", "work");
    expect(result.rc).toBe(2);
    expect(result.err).toContain("invalid hub model");
    expect(result.out).not.toContain("launched");
  }
  editJson(join(home, "profiles.json"), (p) => { delete p.models.stale; });
  const missing = call("run", "--profile", "opencode-smart-auto", "work");
  expect(missing.rc, missing.all).toBe(2);
  expect(missing.err).toContain("invalid hub model");
  const native = call("run", "--profile", "opencode-smart-auto", "work", "--model=native/mine");
  expect(native.rc, native.all).toBe(0);
  expect(native.out).toContain("--model=native/mine");
  expect(native.out).not.toContain("hub-free-auto");
});
