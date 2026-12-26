import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { RunEngine } from "../../../../src/server/runs/auto-dispatch";
import * as spawn from "../../core/adapters/spawn.ts";
import { advanceOnce } from "../../core/commands/advance.ts";
import { nodeDispatch } from "../../core/commands/dispatch.ts";
import { nodeAdd, nodeUpdate } from "../../core/commands/node.ts";
import { runSet } from "../../core/commands/pause.ts";
import { runStart } from "../../core/commands/runs.ts";
import { nodeHold } from "../../core/runs/node-recovery.ts";
import * as load from "../../core/state/load.ts";
import { loadRun } from "../../core/state/store.ts";
import { autoCleanup, seedHome } from "../helpers";

autoCleanup();
const run = "race";
const envKeys = ["HARNESS_ORCH_HOME", "ORCH_AUTO_DISPATCH", "ORCH_LOAD_FILE", "ORCH_LOAD_GATE", "ORCH_LOAD_WAIT_SEC"];
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));

afterEach(() => {
  mock.restore();
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) { delete process.env[key]; }
    else { process.env[key] = originalEnv[key]; }
  }
});

async function setup(...ids: string[]) {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  process.env.ORCH_AUTO_DISPATCH = "1";
  process.env.ORCH_LOAD_FILE = join(home, "load");
  await Bun.write(process.env.ORCH_LOAD_FILE, "0");
  const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
  expect(await runStart([run, "--id", run])).toBe(0);
  expect(await runSet([run, "auto_dispatch", "true"])).toBe(0);
  for (const id of ids) {
    expect(await nodeAdd([run, id, id, "--parallel", "--prompt", "work", "--profile", "claude-default"])).toBe(0);
  }
  const starts: string[] = [];
  const fakeStart: typeof spawn.spawnNode = async ({ nodeId }) => {
    starts.push(nodeId);
    const jobId = `fake-${nodeId}`;
    await mkdir(join(home, "jobs", jobId), { recursive: true });
    return { jobId };
  };
  const adapter = spyOn(spawn, "spawnNode").mockImplementation(fakeStart);
  const stderr = spyOn(process.stderr, "write").mockReturnValue(true);
  return { home, starts, adapter, fakeStart, stderr, stdout };
}

// Advance has the waiting snapshot when it samples load. Interleave the competing writer there without sleeps.
function afterSnapshot(action: () => Promise<void>): void {
  spyOn(load, "loadHold").mockImplementationOnce(async () => {
    await action();
    return null;
  });
}

test("advance observes the engine's start once, continues to the next node and leaves manual dispatch strict", async () => {
  const { home, starts, adapter, fakeStart, stderr, stdout } = await setup("peer", "next", "held");
  expect(await nodeUpdate([run, "next", "--hold", "reserve for advance"])).toBe(0);
  expect(await nodeUpdate([run, "held", "--hold", "manual"])).toBe(0);
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  adapter.mockImplementationOnce(async job => {
    locked.resolve();
    await release.promise;
    return fakeStart(job);
  });
  const exits: number[] = [];
  const engine = new RunEngine(home, {
    log: () => {},
    start: async (args) => {
      const rc = await nodeDispatch(args.slice(2));
      exits.push(rc);
      return rc;
    },
  });
  try {
    engine.evaluate(run);
    const finished = Promise.all(engine.inflight);
    await Promise.race([locked.promise, finished]);
    expect(starts).toEqual([]);
    expect(await nodeUpdate([run, "next", "--clear-hold"])).toBe(0);
    afterSnapshot(async () => { release.resolve(); });
    const rc = await advanceOnce(home, run);
    await finished;
    expect(exits).toEqual([0]);
    expect(rc).toBe(0);
    expect(stderr).not.toHaveBeenCalled();
    expect(stdout).toHaveBeenCalledWith("already running: peer\n");
    expect(stdout).toHaveBeenCalledWith("dispatched: next\nqueued: \n");
    expect((await loadRun(home, run))?.nodes.map(n => [n.id, n.status, n.job_id])).toEqual([
      ["peer", "running", "fake-peer"], ["next", "running", "fake-next"], ["held", "waiting", null],
    ]);
    delete process.env.ORCH_AUTO_DISPATCH;
    expect(await nodeDispatch([run, "peer", "--profile", "claude-default", "again"])).toBe(2);
    expect(stderr).toHaveBeenCalledWith("node dispatch: peer is running, not waiting\n");
    expect(starts).toEqual(["peer", "next"]);
  } finally {
    release.resolve();
    engine.stop();
    await Promise.all(engine.inflight);
  }
});

test("a running flag without a job does not prove a competing start", async () => {
  const { home, starts, stderr } = await setup("peer");
  afterSnapshot(async () => { expect(await nodeUpdate([run, "peer", "running"])).toBe(0); });
  expect(await advanceOnce(home, run)).toBe(1);
  expect(stderr).toHaveBeenCalledWith("node dispatch: peer is running, not waiting\n");
  expect(starts).toEqual([]);
});

test("another node's job is not evidence for this node", async () => {
  const { home, starts } = await setup("peer", "other");
  afterSnapshot(async () => {
    expect(await nodeDispatch([run, "other", "--profile", "claude-default", "work"])).toBe(0);
    expect(await nodeUpdate([run, "peer", "running", "--job", "fake-other"])).toBe(0);
  });
  expect(await advanceOnce(home, run)).toBe(1);
  expect(starts).toEqual(["other"]);
});

test("an engine job that already failed does not count as progress", async () => {
  const { home, starts } = await setup("peer");
  afterSnapshot(async () => {
    expect(await nodeDispatch([run, "peer", "--profile", "claude-default", "work"])).toBe(0);
    expect(await nodeUpdate([run, "peer", "error", "--error", "job failed"])).toBe(0);
  });
  expect(await advanceOnce(home, run)).toBe(1);
  expect(starts).toEqual(["peer"]);
});

test("advance preserves a spawn error even when it shares the refusal code", async () => {
  const { home, adapter } = await setup("peer");
  adapter.mockRejectedValueOnce(Object.assign(new Error("start failed"), { code: 2 }));
  expect(await advanceOnce(home, run)).toBe(1);
  expect(adapter).toHaveBeenCalledTimes(1);
  expect((await loadRun(home, run))?.nodes[0]?.status).toBe("waiting");
});

test("a temporary hold added after scheduling still refuses dispatch", async () => {
  const { home, starts, stderr } = await setup("peer");
  afterSnapshot(async () => {
    expect(await nodeHold([run, "peer", "--kind", "manual", "--reason", "check", "--owner", "ops", "--ttl", "5m"])).toBe(0);
  });
  expect(await advanceOnce(home, run)).toBe(1);
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining("manual hold"));
  expect(starts).toEqual([]);
});

test("a load gate refusal after scheduling still fails advance", async () => {
  const { home, starts, stderr } = await setup("peer");
  process.env.ORCH_LOAD_GATE = "1";
  process.env.ORCH_LOAD_WAIT_SEC = "0";
  afterSnapshot(async () => { await Bun.write(join(home, "load"), "999999"); });
  expect(await advanceOnce(home, run)).toBe(1);
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining("peer held: load"));
  expect(starts).toEqual([]);
});
