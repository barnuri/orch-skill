// Regressions for M2-M5: the start reservation, holds during a start, the pid-less Herdr window and adoption.
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as spawn from "../../core/adapters/spawn.ts";
import { main } from "../../core/cli.ts";
import { dispatchNodeJob } from "../../core/commands/dispatch.ts";
import { holdSafeAction } from "../../core/runs/node-recovery.ts";
import { autoCleanup, cleanEnv, editJson, nodeOf, runState, seedHome } from "../helpers";

autoCleanup();
const saved = process.env;
afterEach(() => {
  mock.restore();
  process.env = saved;
});

function writeJob(home: string, id: string, files: Record<string, string>): void {
  const dir = join(home, "jobs", id);
  mkdirSync(dir, { recursive: true });
  for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), `${value}\n`);
}

async function setup() {
  const home = seedHome();
  process.env = cleanEnv({ HARNESS_ORCH_HOME: home, ORCH_EVENT_ADVANCE: "0" });
  spyOn(process.stdout, "write").mockReturnValue(true);
  spyOn(process.stderr, "write").mockReturnValue(true);
  expect(await main(["run", "start", "audit", "--id", "r"])).toBe(0);
  expect(await main(["node", "add", "r", "a", "work", "--profile", "claude-default", "--prompt", "work"])).toBe(0);
  editJson(join(home, "runs/r/state.json"), (s: any) => { s.repo = home; });
  return home;
}

const start = (o: Parameters<typeof dispatchNodeJob>[4] = {}) =>
  dispatchNodeJob(process.env.HARNESS_ORCH_HOME!, "r", "a", ["--profile", "claude-default", "work"], o);

/** A spawn that stays in progress until `finish`. */
function slowSpawn() {
  const spawned = Promise.withResolvers<void>();
  const result = Promise.withResolvers<{ jobId: string }>();
  const starts = mock(() => {
    spawned.resolve();
    return result.promise;
  });
  spawn.setSpawnNode(starts);
  return { starts, spawned: spawned.promise, finish: () => result.resolve({ jobId: "fake" }), fail: () => result.reject(Object.assign(new Error("no"), { code: 1 })) };
}

for (const [name, off] of [
  ["run automation-pause", () => main(["run", "automation-pause", "r", "10m"])],
  ["auto_dispatch false", () => main(["run", "set", "r", "auto_dispatch", "false"])],
] as const) {
  test(`${name} during a service start still records the job as running`, async () => {
    const home = await setup();
    const s = slowSpawn();
    const pending = start({ automatic: true, service: true });
    await s.spawned;
    expect(await off()).toBe(0);
    s.finish();
    expect((await pending).rc).toBe(0);
    expect(nodeOf(home, "r", "a")).toMatchObject({ status: "running", job_id: "fake" });
    expect(nodeOf(home, "r", "a").start_reservation).toBeUndefined();
  });
}

test("a hold during a start is refused and the job is recorded", async () => {
  const home = await setup();
  const s = slowSpawn();
  const pending = start();
  await s.spawned;
  expect(await main(["node", "hold", "r", "a", "--kind", "manual", "--owner", "o", "--reason", "x", "--ttl", "10m"])).toBe(2);
  expect(await main(["node", "update", "r", "a", "--hold", "maintenance"])).toBe(2);
  s.finish();
  expect((await pending).rc).toBe(0);
  expect(nodeOf(home, "r", "a")).toMatchObject({ status: "running", job_id: "fake" });
});

test("a failed start frees the node for a hold", async () => {
  const home = await setup();
  const s = slowSpawn();
  const pending = start();
  await s.spawned;
  s.fail();
  expect((await pending).rc).toBe(1);
  expect(nodeOf(home, "r", "a").start_reservation).toBeUndefined();
  expect(await main(["node", "update", "r", "a", "--hold", "maintenance"])).toBe(0);
});

test("a bound Herdr job without a pid yet blocks a second start", async () => {
  const home = await setup();
  const s = slowSpawn();
  writeJob(home, "pane", { node: "r/a", herdr_pane: "p1", "herdr-launch.sh": "#!/bin/sh" });
  expect((await start({ automatic: true })).rc).not.toBe(0);
  expect(s.starts).toHaveBeenCalledTimes(0);
});

test("a job that exited 0 before the run recorded it is adopted, not run again", async () => {
  const home = await setup();
  const starts = mock(async () => ({ jobId: "second" }));
  spawn.setSpawnNode(starts);
  editJson(join(home, "runs/r/state.json"), (s: any) => {
    s.nodes[0].start_reservation = { token: "t1", attempt: 0, pid: 0, tier: "", repo: home, hub_route: false, profile_role: "", prompt: "work", dispatch_args: [], data_policy: "", messages: [] };
  });
  writeJob(home, "first", { node: "r/a", start_token: "t1", exit_code: "0", adapter: "claude" });
  expect(await start({ automatic: true })).toEqual({ rc: 0, jobId: "first" });
  expect(starts).toHaveBeenCalledTimes(0);
  expect(nodeOf(home, "r", "a")).toMatchObject({ status: "running", job_id: "first", adapter: "claude" });
});

test("a new hold names the safe action of its kind", async () => {
  const home = await setup();
  for (const [kind, expected] of [
    ["manual", "only the owner releases it"],
    ["quota", "quota"],
    ["dependency", "dependencies settle"],
    ["missing_input", "missing input"],
    ["timed", "next check"],
  ] as const) {
    expect(await main(["node", "hold", "r", "a", "--kind", kind, "--owner", "o", "--reason", "x", "--ttl", "10m", "--input", "nope"])).toBe(0);
    expect(holdSafeAction(runState(home, "r").nodes[0].temp_hold)).toContain(expected);
    expect(await main(["node", "unhold", "r", "a", "--reason", "next"])).toBe(0);
  }
});
