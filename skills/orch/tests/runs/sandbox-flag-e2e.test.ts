import { test, expect, setDefaultTimeout } from "bun:test";
import { join } from "node:path";
import { autoCleanup, editJson, fakeBin, orch, runState, seedHome } from "../helpers";
autoCleanup();
setDefaultTimeout(120_000);

// Real CLI, fake harness binaries, isolated HARNESS_ORCH_HOME per test. --sandbox goes run start -> node add -> dispatch -> retry.
function setup() {
  const home = seedHome();
  editJson(join(home, "profiles.json"), (p) => {
    p.settings.disabled_harnesses = [];
    p.models = { m: { slug: "sonnet", harnesses: ["claude", "aider"] } };
    p.profiles = {
      paid: { harness: "claude", model: "m", cost: "subscription", usage: ["runs"] },
      free: { harness: "aider", model: "m", cost: "free", usage: ["runs"] },
      nat: { harness: "opencode", model: "m", cost: "free", route: "native", source: "native", usage: ["runs"] },
      unknown: { harness: "aider", model: "m", usage: ["runs"] },
      loc: { harness: "local-llm", model: "m", cost: "free", usage: ["runs"] },
    };
  });
  const bin = fakeBin({ claude: `echo fake-claude`, aider: `echo fake-aider`, opencode: `echo fake-oc`, "local-llm": `echo fake-local` });
  return { home, o: orch(home, { PATH: `${bin}:/usr/bin:/bin`, ORCH_BIN_DIRS: bin, ORCH_AUTO_DISPATCH: "" }) };
}

for (const role of ["any-profile", "any-profile-cheapest", "any-profile-efficient"]) {
  test(`sandbox run: ${role} routes to the free non-local profile, retry stays free`, () => {
    const { home, o } = setup();
    expect(o("run", "start", "t", "--id", "r1", "--sandbox").rc).toBe(0);
    expect(runState(home, "r1").sandbox).toBe(true);
    expect(o("node", "add", "r1", "n1", "task", "--parallel", "--profile", role, "--role", "implementation").rc).toBe(0);
    const d = o("node", "dispatch", "r1", "n1", "--profile", role, "go");
    expect(d.rc).toBe(0);
    expect(runState(home, "r1").nodes[0].profile).toBe("free");
  });
}

test("sandbox run refuses explicit paid, unknown-price and local profiles at dispatch and retry", () => {
  const { home, o } = setup();
  o("run", "start", "t", "--id", "r1", "--sandbox");
  for (const p of ["paid", "unknown", "loc"]) {
    o("node", "add", "r1", p, "task", "--parallel", "--profile", p, "--role", "planning");
    const d = o("node", "dispatch", "r1", p, "--profile", p, "go");
    expect(d.rc).not.toBe(0);
    expect(d.err + d.out).toContain("sandbox");
    expect(o("node", "update", "r1", p, "error", "--error", "x").rc).toBe(0);
    const r = o("node", "retry", "r1", p, "--profile", p, "go");
    expect(r.rc).not.toBe(0);
    expect(r.err + r.out).toContain("sandbox");
  }
  expect(runState(home, "r1").nodes.every((n: any) => n.status !== "running" && n.status !== "done")).toBe(true);
});

test("node --sandbox alone gates that node; retry of a free explicit profile works", () => {
  const { home, o } = setup();
  o("run", "start", "t", "--id", "r1");
  expect(o("node", "add", "r1", "n1", "task", "--parallel", "--profile", "paid", "--role", "planning", "--sandbox").rc).toBe(0);
  expect(o("node", "dispatch", "r1", "n1", "--profile", "paid", "go").rc).not.toBe(0);
  expect(o("node", "update", "r1", "n1", "error", "--error", "x").rc).toBe(0);
  expect(o("node", "retry", "r1", "n1", "--profile", "free", "go").rc).toBe(0);
  expect(runState(home, "r1").nodes[0].profile).toBe("free");
});

test("non-sandbox run keeps explicit paid and local profiles", () => {
  const { home, o } = setup();
  o("run", "start", "t", "--id", "r1");
  expect(runState(home, "r1").sandbox).toBeUndefined();
  for (const p of ["paid", "loc"]) {
    o("node", "add", "r1", p, "task", "--parallel", "--profile", p, "--role", "planning");
    const d = o("node", "dispatch", "r1", p, "--profile", p, "go");
    expect(d.rc).toBe(0);
  }
});

test("sandbox run keeps a free native OpenCode route runnable (remote, not local)", () => {
  const { o } = setup();
  o("run", "start", "t", "--id", "r1", "--sandbox");
  o("node", "add", "r1", "n1", "task", "--parallel", "--profile", "nat", "--role", "planning");
  expect(o("node", "dispatch", "r1", "n1", "--profile", "nat", "go").rc).toBe(0);
});
