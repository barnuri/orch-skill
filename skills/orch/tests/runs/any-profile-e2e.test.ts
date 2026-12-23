import { test, expect, setDefaultTimeout } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { autoCleanup, editJson, fakeBin, orch, runState, seedHome, tempDir } from "../helpers";
autoCleanup();
setDefaultTimeout(120_000);

// Isolated HARNESS_ORCH_HOME per test (seedHome), fake claude binary, fixture usage snapshot. No live calls.
function setup(opts: { usedPct: number; profiles: Record<string, any> }) {
  const home = seedHome();
  editJson(join(home, "profiles.json"), (p) => {
    p.settings.disabled_harnesses = [];
    p.models = { m: { slug: "sonnet", harnesses: ["claude", "aider"] } };
    p.profiles = opts.profiles;
  });
  const snap = join(tempDir("snap-"), "usage.json");
  writeFileSync(snap, JSON.stringify({ api: { type: "subscription" }, captured_at: new Date().toISOString(), rate_limits: { five_hour: { used_percentage: opts.usedPct } } }));
  const bin = fakeBin({ claude: `echo fake-claude` });
  const o = orch(home, { PATH: `${bin}:/usr/bin:/bin`, ORCH_BIN_DIRS: bin, CLAUDE_USAGE_SNAPSHOT: snap, ORCH_AUTO_DISPATCH: "" });
  return { home, o };
}
const P = { sub: { harness: "claude", model: "m", cost: "subscription", usage: ["runs"] }, free: { harness: "aider", model: "m", cost: "free", usage: ["runs"] } };

function start(o: ReturnType<typeof orch>, role: string, extra: string[] = []) {
  expect(o("run", "start", "t", "--id", "r1").rc).toBe(0);
  const add = o("node", "add", "r1", "n1", "task", "--parallel", "--profile", role, "--role", "implementation", ...extra);
  expect(add.rc).toBe(0);
  return o("node", "dispatch", "r1", "n1", "--profile", role, "go");
}

test("run -> add -> dispatch resolves Any profile from real snapshot, verified quota", () => {
  const { home, o } = setup({ usedPct: 10, profiles: { sub: P.sub } });
  const d = start(o, "any-profile");
  expect(d.rc).toBe(0);
  const n = runState(home, "r1").nodes[0];
  expect(n.profile).toBe("sub");
  expect(n.profile_role).toBe("any-profile");
});

test("exhausted quota is rejected, no fallback to another paid profile", () => {
  const { home, o } = setup({ usedPct: 99, profiles: { sub: P.sub } });
  const d = start(o, "any-profile");
  expect(d.rc).not.toBe(0);
  expect(d.err + d.out).toContain("wait-quota");
  expect(runState(home, "r1").nodes[0].status).toBe("waiting");
});

test("unavailable harness is rejected", () => {
  const { o } = setup({ usedPct: 10, profiles: { free: P.free } });
  const d = start(o, "any-profile");
  expect(d.rc).not.toBe(0);
  expect(d.err + d.out).toContain("unavailable");
});

test("explicit profile selection is preserved (not rerouted)", () => {
  const { home, o } = setup({ usedPct: 99, profiles: { sub: P.sub, free: { ...P.free, harness: "claude" } } });
  expect(o("run", "start", "t", "--id", "r1").rc).toBe(0);
  expect(o("node", "add", "r1", "n1", "task", "--parallel", "--profile", "sub", "--role", "planning").rc).toBe(0);
  const d = o("node", "dispatch", "r1", "n1", "--profile", "sub", "go");
  expect(d.rc).toBe(0);
  expect(runState(home, "r1").nodes[0].profile).toBe("sub");
});

test("node add rejects a bad role, accepts valid roles", () => {
  const { o } = setup({ usedPct: 10, profiles: { sub: P.sub } });
  o("run", "start", "t", "--id", "r1");
  expect(o("node", "add", "r1", "a", "x", "--parallel", "--role", "bogus").rc).not.toBe(0);
  expect(o("node", "add", "r1", "b", "x", "--parallel", "--role", "validation").rc).toBe(0);
});
