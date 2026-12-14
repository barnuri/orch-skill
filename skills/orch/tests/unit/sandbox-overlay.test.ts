import { expect, test } from "bun:test";
import { join } from "node:path";
import { autoCleanup, orch, readJson, tempDir, tempHome } from "../helpers/index.ts";
import { loadProfile } from "../../core/adapters/spawn.ts";
import { profilePick } from "../../core/adapters/routing.ts";

autoCleanup();

const sandboxHome = () => {
  const home = tempHome();
  const env = { ORCH_PROFILES_OVERLAY: join(tempDir(), "none.json"), ORCH_PROFILES_SANDBOX: "1" };
  expect(orch(home, env)("init").rc).toBe(0);
  return { home, env, doc: readJson(join(home, "profiles.json")) };
};

test("sandbox overlay leaves only free hub profiles enabled", () => {
  const { doc } = sandboxHome();
  const enabled = Object.entries(doc.profiles).filter(([, p]: any) => p.enabled !== false) as [string, any][];
  expect(enabled.length).toBeGreaterThan(3);
  for (const [name, p] of enabled) {
    expect([name, p.cost]).toEqual([name, "free"]);
    expect([name, p.route === "native" || p.source === "native"]).toEqual([name, false]);
  }
  expect(doc.profiles["claude-llm-hub-free"].enabled).not.toBe(false);
  expect(doc.profiles["opencode-hub"].enabled).not.toBe(false);
});

test("sandbox overlay disables paid harnesses, sets free coordinator and free_only", () => {
  const { doc } = sandboxHome();
  expect(doc.settings.free_only).toBe(true);
  expect(doc.settings.disabled_harnesses).toEqual(expect.arrayContaining(["cursor-agent", "copilot", "antigravity"]));
  expect(doc.settings.disabled_harnesses).not.toContain("claude");
  expect(doc.settings.coordinator_model).toBe("llm-hub/free/auto");
  expect(doc.settings.default_profile).toBe("opencode-hub");
  for (const n of ["claude-haiku", "claude-opus", "claude-default", "claude-planner", "cursor-default", "copilot-default", "copilot-planner", "copilot-free", "kilo-native-free", "antigravity-free"]) {
    expect([n, doc.profiles[n].enabled]).toEqual([n, false]);
    expect(doc.profiles[n].harness).toBeTruthy();
  }
});

test("profile pick in a sandbox home never returns a paid profile", () => {
  const home = sandboxHome();
  const o = orch(home.home, home.env);
  for (const c of ["trivial", "small", "medium", "large"]) {
    expect(o("profile", "pick", "rewrite the scheduler", "--complexity", c).out.split("\n")[0]).toMatch(/^profile=\S+-(hub|llm-hub-free)/);
  }
});

test("host profiles stay unchanged without the sandbox flag", () => {
  const home = tempHome();
  const o = orch(home, { ORCH_PROFILES_OVERLAY: join(tempDir(), "none.json") });
  expect(o("init").rc).toBe(0);
  const doc = readJson(join(home, "profiles.json"));
  expect(doc.settings.free_only).toBeUndefined();
  expect(doc.settings.disabled_harnesses).toEqual([]);
  expect(doc.profiles["claude-haiku"].enabled).not.toBe(false);
  expect(doc.settings.coordinator_model).toBe("llm-hub/copilot/claude-sonnet-5-5");
});

const catalog = (settings: Record<string, unknown>) => ({
  settings,
  profiles: {
    paid: { harness: "claude", cost: "subscription", enabled: true, priority: 9 },
    free: { harness: "opencode", cost: "free", enabled: true },
  },
});

test("free_only setting makes pick skip paid profiles without --policy", () => {
  expect(profilePick(catalog({}), [], "medium", "", true)?.name).toBe("paid");
  expect(profilePick(catalog({ free_only: true }), [], "medium", "", true)?.name).toBe("free");
  expect(profilePick(catalog({ free_only: true }), [], "medium", "", true)?.reason).toContain("policy=free-only");
});

test("free_only never falls back to a paid default_profile", () => {
  const cat = catalog({ free_only: true, default_profile: "paid" });
  cat.profiles.free.enabled = false;
  expect(profilePick(cat, [], "medium", "", true)).toBeNull();
});

test("spawn refuses a non-free profile when free_only is set", async () => {
  const { home } = sandboxHome();
  const refused = await loadProfile(home, "claude-haiku", { PATH: process.env.PATH ?? "" });
  expect(refused.ok).toBe(false);
  const free = await loadProfile(home, "opencode-hub", { PATH: process.env.PATH ?? "" });
  expect(free.rc ?? 0).not.toBe(2);
});
