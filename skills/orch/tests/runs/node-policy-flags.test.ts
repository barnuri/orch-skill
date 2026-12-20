import { test, expect } from "bun:test";
import { orch, seedHome, autoCleanup, runState, fakeBin, readText } from "../helpers";
import { join } from "node:path";
autoCleanup();

const setup = () => {
  const home = seedHome();
  const log = join(home, "fake.log");
  const bin = fakeBin({ codex: `echo "ARGV $*" >> "${log}"\necho "POLICY=$ORCH_TASK_DATA_POLICY" >> "${log}"\nexit 0` });
  const o = orch(home, { PATH: `${bin}:${process.env.PATH}` });
  return { home, log, o };
};

test("node add accepts and persists --data-policy, rejects bad values", () => {
  const { home, o } = setup();
  o("run", "start", "p", "--id", "pol-1");
  expect(o("node", "add", "pol-1", "plan", "Plan the task", "--data-policy", "no-train").rc).toBe(0);
  expect(o("node", "add", "pol-1", "impl", "Implement the task", "--after", "plan", "--data-policy", "may-train").rc).toBe(0);
  const n = runState(home, "pol-1").nodes;
  expect(n[0].data_policy).toBe("no-train");
  expect(n[1].data_policy).toBe("may-train");
  for (const bad of [["--data-policy", "bogus"], ["--data-policy"]]) {
    const r = o("node", "add", "pol-1", "x", "X", ...bad);
    expect(r.rc).not.toBe(0);
  }
  expect(runState(home, "pol-1").nodes.length).toBe(2);
});

test("node dispatch validates policy flags after the prompt and passes the effective policy", async () => {
  const { home, log, o } = setup();
  o("run", "start", "p", "--id", "pol-2");
  o("node", "add", "pol-2", "plan", "Plan", "--data-policy", "no-train");
  o("node", "add", "pol-2", "impl", "Impl", "--data-policy", "may-train");
  let r = o("node", "dispatch", "pol-2", "plan", "codex", "hello", "--data-policy", "bogus");
  expect(r.rc).not.toBe(0);
  r = o("node", "dispatch", "pol-2", "plan", "codex", "hello", "--data-policy", "may-train", "--flag", "v");
  expect(r.rc).toBe(0);
  o("wait", r.out.trim(), "--timeout", "60", "--interval", "0.1");
  const plan = runState(home, "pol-2").nodes[0];
  // No privacy downgrade: the node keeps no-train though the dispatch asked may-train.
  expect(plan.data_policy).toBe("no-train");
  expect(plan.dispatch_args).toEqual(["--flag", "v"]);
  const text = readText(log);
  expect(text).toContain("POLICY=no-train");
  expect(text).not.toContain("--data-policy");
  for (const dup of [["--data-policy", "bogus", "--data-policy", "no-train"], ["--data-policy", "may-train", "--data-policy", "no-train"], ["--data-policy", "no-train", "--data-policy", "may-train"]]) {
    expect(o("node", "dispatch", "pol-2", "impl", "codex", "hello", ...dup).rc).not.toBe(0);
  }
  r = o("node", "dispatch", "pol-2", "impl", "codex", "hello", "--data-policy", "no-train");
  o("wait", r.out.trim(), "--timeout", "60", "--interval", "0.1");
  expect(runState(home, "pol-2").nodes[1].data_policy).toBe("no-train");
  expect(readText(log)).toContain("POLICY=no-train");
});

test("inherited no-train is not weakened; run no-train is kept; --profile before prompt works", async () => {
  const home = seedHome();
  const log = join(home, "fake.log");
  const bin = fakeBin({ codex: `echo "POLICY=$ORCH_TASK_DATA_POLICY" >> "${log}"\nexit 0` });
  const o = orch(home, { PATH: `${bin}:${process.env.PATH}`, ORCH_TASK_DATA_POLICY: "no-train" });
  o("run", "start", "p", "--id", "pol-3");
  o("node", "add", "pol-3", "a", "A", "--data-policy", "may-train");
  const pf = join(home, "profiles.json");
  const doc = JSON.parse(readText(pf));
  doc.profiles.pinned = { harness: "codex", model: "m-pin", allowed_models: ["m-pin"], flags: [], env: {}, auth: [] };
  doc.models["m-pin"] = { slug: "m/pin", harnesses: ["codex"], description: "test" };
  await Bun.write(pf, JSON.stringify(doc));
  const r2 = o("node", "dispatch", "pol-3", "a", "--profile", "pinned", "hello", "--data-policy", "may-train");
  expect(r2.rc).toBe(0);
  o("wait", r2.out.trim(), "--timeout", "60", "--interval", "0.1");
  expect(runState(home, "pol-3").nodes[0].data_policy).toBe("no-train");
  expect(readText(log)).toContain("POLICY=no-train");
});
