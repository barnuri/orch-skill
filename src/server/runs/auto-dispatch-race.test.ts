import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import * as spawn from "../../../skills/orch/core/adapters/spawn";
import { advanceOnce } from "../../../skills/orch/core/commands/advance";
import { jobCreate } from "../../../skills/orch/core/commands/demo";
import { nodeDispatch } from "../../../skills/orch/core/commands/dispatch";
import { nodeAdd, nodeUpdate } from "../../../skills/orch/core/commands/node";
import { runResume, runSet } from "../../../skills/orch/core/commands/pause";
import { runStart } from "../../../skills/orch/core/commands/runs";
import * as load from "../../../skills/orch/core/state/load";
import { loadRun } from "../../../skills/orch/core/state/store";
import { autoCleanup, seedHome } from "../../../skills/orch/tests/helpers";
import { engineDir, RunEngine } from "./auto-dispatch";

const RUN = "race";
const NODE = "peer";
const PROFILE = "claude-default";
const RETRY_MS = 23_456;
const envKeys = ["HARNESS_ORCH_HOME", "ORCH_AUTO_DISPATCH", "ORCH_LOAD_FILE", "ORCH_EVENT_ADVANCE"];
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));

autoCleanup();
afterEach(() => {
  mock.restore();
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) { delete process.env[key]; }
    else { process.env[key] = originalEnv[key]; }
  }
});

async function addNode(run: string, node: string): Promise<void> {
  expect(await nodeAdd([run, node, node, "--parallel", "--prompt", "work", "--profile", PROFILE])).toBe(0);
}

async function setup(exitCode = "-") {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  process.env.ORCH_AUTO_DISPATCH = "1";
  process.env.ORCH_EVENT_ADVANCE = "0";
  process.env.ORCH_LOAD_FILE = join(home, "load");
  await Bun.write(process.env.ORCH_LOAD_FILE, "0");
  const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
  spyOn(process.stderr, "write").mockReturnValue(true);
  expect(await runStart([RUN, "--id", RUN])).toBe(0);
  expect(await runSet([RUN, "auto_dispatch", "true"])).toBe(0);
  await addNode(RUN, NODE);
  const adapter = spyOn(spawn, "spawnNode").mockImplementation(async ({ nodeId }) => ({
    jobId: jobCreate(home, "claude", PROFILE, nodeId, exitCode),
  }));
  const logs: string[] = [];
  const exits: number[] = [];
  const gate = Promise.withResolvers<void>();
  const engine = new RunEngine(home, {
    log: line => logs.push(line),
    retryMs: RETRY_MS,
    start: async args => {
      await gate.promise;
      const rc = await nodeDispatch(args.slice(2));
      exits.push(rc);
      return rc;
    },
  });
  const timers = spyOn(globalThis, "setTimeout");
  const finish = async (rc: number, failed = false): Promise<void> => {
    gate.resolve();
    await Promise.all(engine.inflight);
    engine.stop();
    expect(exits).toEqual([rc]);
    const claim = `${NODE}@0`;
    expect(readdirSync(join(engineDir(home, RUN), "claims"))).toEqual([failed ? `${claim}.failed-1` : claim]);
    expect(logs.filter(line => line.includes("failed") || line.includes("retry"))).toEqual(failed
      ? [expect.stringContaining(`start failed ${RUN} ${NODE}: dispatch exit ${rc} (retry 1/2`)] : []);
    expect(timers.mock.calls.filter(([, delay]) => delay === RETRY_MS)).toHaveLength(failed ? 1 : 0);
  };
  return { home, adapter, stdout, engine, finish };
}

test("advance wins after the engine claims the node: one start, no failure or retry", async () => {
  const { home, adapter, engine, finish } = await setup();
  engine.evaluate(RUN);
  expect(await advanceOnce(home, RUN)).toBe(0);
  await finish(2);
  expect(adapter).toHaveBeenCalledTimes(1);
});

test("the engine wins after advance reads the waiting node: both recognize one start", async () => {
  const { home, adapter, stdout, engine, finish } = await setup();
  spyOn(load, "loadHold").mockImplementationOnce(async () => {
    engine.evaluate(RUN);
    await finish(0);
    return null;
  });
  expect(await advanceOnce(home, RUN)).toBe(0);
  expect(stdout).toHaveBeenCalledWith(`already running: ${NODE}\n`);
  expect(adapter).toHaveBeenCalledTimes(1);
});

test("a genuine spawn failure with the same exit code still retries", async () => {
  const { adapter, engine, finish } = await setup();
  adapter.mockRejectedValueOnce(Object.assign(new Error("spawn failed"), { code: 2 }));
  engine.evaluate(RUN);
  await finish(2, true);
  expect(adapter).toHaveBeenCalledTimes(1);
});

for (const exit of ["0", "1"]) {
  test(`an exit_code of ${exit} invalidates a running job binding`, async () => {
    const { home, engine, finish } = await setup(exit);
    engine.evaluate(RUN);
    expect(await advanceOnce(home, RUN)).toBe(0);
    await finish(2, true);
  });
}

test("a running flag without a bound job still fails", async () => {
  const { engine, finish } = await setup();
  engine.evaluate(RUN);
  expect(await nodeUpdate([RUN, NODE, "running"])).toBe(0);
  await finish(2, true);
});

test("a missing binding cannot prove a new start", async () => {
  const { home, engine, finish } = await setup();
  engine.evaluate(RUN);
  const job = jobCreate(home, "claude", PROFILE, NODE, "-");
  expect(await nodeUpdate([RUN, NODE, "running", "--job", job])).toBe(0);
  await finish(2, true);
});

test("a new job on a node that left running still fails", async () => {
  const { home, engine, finish } = await setup();
  engine.evaluate(RUN);
  expect(await advanceOnce(home, RUN)).toBe(0);
  expect(await nodeUpdate([RUN, NODE, "blocked-user", "--needs-user", "input"])).toBe(0);
  await finish(2, true);
});

for (const [run, node] of [[RUN, "other"], ["other", NODE], [RUN, NODE]] as const) {
  test(`a prior job bound to ${run}/${node} cannot prove a new start`, async () => {
    const { home, engine, adapter, finish } = await setup();
    if (run !== RUN) { expect(await runStart([run, "--id", run])).toBe(0); }
    if (run !== RUN || node !== NODE) { await addNode(run, node); }
    expect(await nodeDispatch([run, node, "--profile", PROFILE, "work"])).toBe(0);
    const job = (await loadRun(home, run))?.nodes.find(n => n.id === node)?.job_id;
    if (typeof job !== "string") { throw new Error("Missing fake job"); }
    if (run === RUN && node === NODE) {
      // Resume can leave the previous job ID on a waiting node.
      adapter.mockRejectedValueOnce(new Error("resume failed"));
      expect(await runResume([RUN])).toBe(1);
      expect((await loadRun(home, RUN))?.nodes[0]).toMatchObject({ status: "waiting", job_id: job });
    }
    engine.evaluate(RUN);
    expect(await nodeUpdate([RUN, NODE, "running", "--job", job])).toBe(0);
    await finish(2, true);
  });
}
