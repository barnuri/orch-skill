import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { autoCleanup, editJson, fakeBin, orch, readJson, seedHome } from "../helpers";
import { effectiveHarness, profileRunnable } from "../../core/adapters/routing.ts";
import { gapProfile } from "../../core/commands/gaps.ts";
import { builderProfile } from "../../core/commands/idle-autopilot.ts";
import { stripOrchFlags } from "../../core/adapters/spawn.ts";
import { freehandRefusal } from "../../core/adapters/freehand.ts";
autoCleanup();

// A fake freehand that reports its argv as the summary.
const freehandBin = () => fakeBin({ freehand: `printf '{"type":"result","status":"ok","summary":"ARGV %s"}\\n' "$*"` });

function swapHome(): string {
  const home = seedHome();
  editJson(join(home, "profiles.json"), (p) => {
    p.models["hub-claude-sonnet-5-5"] = { slug: "copilot/claude-sonnet-5-5", harnesses: ["opencode"], tags: ["hub", "pinned"] };
    p.profiles["opencode-sonnet-verify"] = { harness: "opencode", model: "hub-claude-sonnet-5-5", allowed_models: ["hub-claude-sonnet-5-5"], flags: ["--pure"], env: {}, auth: [], usage: ["runs"] };
    p.profiles["opencode-chip-exec"] = { harness: "opencode", model: "hub-claude-sonnet-5-5", flags: [], env: {}, auth: [], usage: ["runs"] };
    p.profiles["pinned-op"] = { harness: "opencode", harness_pin: true, model: "hub-claude-sonnet-5-5", flags: [], env: {}, auth: [], usage: ["runs"] };
    p.settings.disabled_harnesses = ["opencode", "claude"];
    p.settings.active_harness = "freehand";
    p.settings.freehand_host_ok = true;
  });
  return home;
}

describe("settings.active_harness", () => {
  test("effectiveHarness: active wins unless harness_pin", () => {
    const cat = { settings: { active_harness: "freehand" } };
    expect(effectiveHarness(cat, { harness: "opencode" })).toBe("freehand");
    expect(effectiveHarness(cat, { harness: "opencode", harness_pin: true })).toBe("opencode");
    expect(effectiveHarness({ settings: {} }, { harness: "opencode" })).toBe("opencode");
  });

  test("an opencode profile runs on freehand with the hub model slug when opencode is disabled", () => {
    const home = swapHome();
    const r = orch(home, { PATH: `${freehandBin()}:${process.env.PATH}`, ORCH_FREEHAND_CONTAINER: "" })("run", "--profile", "opencode-sonnet-verify", "do it", "--role", "implementation");
    expect(r.err).not.toContain("is disabled");
    expect(r.rc).toBe(0);
    expect(r.out).toContain("--model copilot/claude-sonnet-5-5");
    expect(r.out).not.toContain("--role");
    expect(r.out).not.toContain("--pure");
  });

  test("an unmapped model is never passed: dispatch fails early", () => {
    const home = swapHome();
    editJson(join(home, "profiles.json"), (p) => {
      p.models["cl-sonnet"] = { slug: "sonnet", harnesses: ["claude"] };
      p.profiles["cl"] = { harness: "claude", model: "cl-sonnet", flags: [], env: {}, auth: [], usage: ["runs"] };
      delete p.models["hub-free-auto"]; p.profiles["cl-auto"] = { harness: "claude", model: "hub-free-auto", flags: [], env: {}, auth: [], usage: ["runs"] };
    });
    const o = orch(home, { PATH: `${freehandBin()}:${process.env.PATH}`, ORCH_FREEHAND_CONTAINER: "" });
    const r = o("run", "--profile", "cl", "x");
    expect(r.rc).toBe(2);
    expect(r.err).toContain("no hub mapping");
    editJson(join(home, "profiles.json"), (p) => { p.settings.llm_hub = { mode: "smart-auto" }; });
    const a = o("run", "--profile", "cl-auto", "x");
    expect(a.rc).toBe(0);
    expect(a.out).toContain("--model hub/smart-auto-balance");
    expect(a.out).not.toContain("hub-free-auto");
  });

  test("a pinned profile keeps its harness and stays disabled", () => {
    const r = orch(swapHome())("run", "--profile", "pinned-op", "x");
    expect(r.rc).toBe(2);
    expect(r.err).toContain('harness "opencode" is disabled');
  });

  test("without active_harness the old disabled error stands", () => {
    const home = swapHome();
    editJson(join(home, "profiles.json"), (p) => { delete p.settings.active_harness; });
    const r = orch(home)("run", "--profile", "opencode-sonnet-verify", "x");
    expect(r.rc).toBe(2);
    expect(r.err).toContain('harness "opencode" is disabled');
  });

  test("harness use / status / none", () => {
    const home = swapHome();
    const o = orch(home);
    expect(o("harness", "use", "opencode").rc).toBe(2);
    expect(o("harness", "use", "bogus").rc).toBe(2);
    expect(o("harness", "use", "none").rc).toBe(0);
    expect(readJson(join(home, "profiles.json")).settings.active_harness).toBeUndefined();
    expect(o("harness", "use", "freehand").rc).toBe(0);
    expect(readJson(join(home, "profiles.json")).settings.active_harness).toBe("freehand");
    const st = JSON.parse(o("harness", "status", "--json").out);
    expect(st.active_harness).toBe("freehand");
    const row = st.profiles.find((p: any) => p.name === "opencode-sonnet-verify");
    expect(row).toMatchObject({ preferred: "opencode", harness: "freehand", runnable: true });
    expect(st.profiles.find((p: any) => p.name === "pinned-op")).toMatchObject({ harness: "opencode", runnable: false });
    expect(o("harness", "status").out).toContain("active_harness: freehand");
  });

  test("internal pickers: gap profile, builder default and profileRunnable follow the swap", () => {
    const doc = readJson(join(swapHome(), "profiles.json"));
    expect(profileRunnable(doc, "opencode-chip-exec")).toBe(true);
    expect(gapProfile(doc)?.profile).toBe("opencode-chip-exec");
    delete doc.settings.active_harness;
    expect(profileRunnable(doc, "opencode-chip-exec")).toBe(false);
    doc.settings.default_profile = "pinned-op";
    doc.settings.builder_profile = "opencode-chip-exec";
    expect(gapProfile(doc)).toBeNull();
    expect(gapProfile({ profiles: {}, settings: {} })?.profile).toBe("opencode-chip-exec");
    expect(builderProfile({ nodes: [] }, doc)).toBe("");
  });
});

describe("freehand fixes", () => {
  test("stripOrchFlags drops orch flags with values, keeps the rest", () => {
    expect(stripOrchFlags(["--model", "m", "--role", "implementation", "--tier=x", "--plan-backed", "--effort", "high"])).toEqual(["--model", "m", "--effort", "high"]);
  });

  test("freehand host runs: allowed by ORCH_FREEHAND_HOST_OK, refused otherwise", () => {
    expect(freehandRefusal({})).toContain("runs only inside a container");
    expect(freehandRefusal({ ORCH_FREEHAND_HOST_OK: "1" })).toBeNull();
  });

  test("profile freehand_host_ok skips the container guard", () => {
    const home = seedHome();
    editJson(join(home, "profiles.json"), (p) => {
      p.profiles["fh"] = { harness: "freehand", freehand_host_ok: true, flags: [], env: {}, auth: [], usage: ["runs"] };
      p.profiles["fh-guarded"] = { harness: "freehand", flags: [], env: {}, auth: [], usage: ["runs"] };
    });
    const o = orch(home, { PATH: `${freehandBin()}:${process.env.PATH}`, ORCH_FREEHAND_CONTAINER: "" });
    expect(o("run", "--profile", "fh", "x").rc).toBe(0);
    const g = o("run", "--profile", "fh-guarded", "x");
    expect(g.rc).toBe(126);
  });
});

describe("freehand swap without host flag", () => {
  test("keeps the profile's own harness instead of exit 126", () => {
    const home = swapHome();
    editJson(join(home, "profiles.json"), (p) => {
      p.settings.freehand_host_ok = false;
      p.settings.disabled_harnesses = [];
    });
    const r = orch(home, { PATH: `${freehandBin()}:${process.env.PATH}`, ORCH_FREEHAND_CONTAINER: "" })("run", "--profile", "opencode-sonnet-verify", "do it");
    expect(r.rc).not.toBe(126);
    expect(r.err).not.toContain("adapter_freehand: refused");
  });
});
