import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { join } from "node:path";
import { WatchdogService } from "../../../../src/server/watchdog/watchdog-service";
import * as spawn from "../../core/adapters/spawn.ts";
import { main } from "../../core/cli.ts";
import * as load from "../../core/state/load.ts";
import * as locks from "../../core/state/lock.ts";
import { autoCleanup, cleanEnv, editJson, events, nodeOf, seedHome } from "../helpers";

autoCleanup();
const run = "fence";
const id = "worker";
const saved = process.env;

afterEach(() => {
  mock.restore();
  process.env = saved;
});

async function node(command: string, ...args: string[]) {
  expect(await main(["node", command, run, id, ...args])).toBe(0);
}

const result = (summary: string) => node("result", "--verdict", "partial", "--summary", summary, "--follow-up", "review");
const hold = () => node("update", "--hold", "operator review");
const tempHold = () => node("hold", "--kind", "manual", "--owner", "operator", "--reason", "review", "--ttl", "10m");
const advance = () => main(["run", "advance", run, "--no-finish"]);

async function setup(status: "error" | "waiting" = "error", held = false) {
  const home = seedHome();
  process.env = cleanEnv({
    HARNESS_ORCH_HOME: home,
    ORCH_EVENT_ADVANCE: "0",
    ORCH_AUTO_DISPATCH: "1",
    ORCH_LOAD_GATE: "1",
    ORCH_LOAD_FILE: join(home, "load"),
  });
  await Bun.write(join(home, "load"), "0");
  spyOn(process.stdout, "write").mockReturnValue(true);
  const starts = mock(async () => ({ jobId: "fake" }));
  spawn.setSpawnNode(starts);
  expect(await main(["run", "start", run, "--id", run])).toBe(0);
  await node("add", "work", "--profile", "claude-default", "--prompt", "work");
  if (held) { await tempHold(); }
  await result("first result");
  if (status === "error") { await node("update", "error", "--error", "4 failures in 2 files"); }
  const due = (deadline = "2000-01-01T00:00:00Z") => editJson(join(home, "runs", run, "state.json"), state => {
    state.repo = home;
    state.coordinator = null;
    if (state.nodes[0].status === "error") { state.nodes[0].next_retry_at = deadline; }
  });
  due();
  const read = () => {
    const n = nodeOf(home, run, id);
    return { ...n, attempts: n.attempts ?? [] };
  };
  const retries = () => events(home, run).filter(event => ["retry", "resumed"].includes(event.kind));
  const first = read().result;
  expect(first.summary).toBe("first result");
  function unchanged(before: ReturnType<typeof read>) {
    expect(starts).not.toHaveBeenCalled();
    expect(retries()).toEqual([]);
    expect(read()).toEqual(before);
  }
  function started() {
    expect(read().attempts).toHaveLength(1);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(retries().filter(event => event.kind === "retry")).toHaveLength(1);
    expect(read()).toMatchObject({ status: "running", job_id: "fake", result: null, attempts: [{ result: first }] });
  }
  return { home, due, starts, read, retries, first, unchanged, started };
}

// Capture the actual watchdog command. Execute it only after the competing CLI writer has finished.
async function watchdogRetry(home: string, transition?: () => Promise<void>) {
  const plans: string[][] = [];
  const dog = new WatchdogService(home, {
    run: async args => {
      if (args[0] === "node" && args[1] === "retry") { plans.push(args); }
      return 0;
    },
    engineStart: async () => 0,
    health: () => null,
    log: () => {},
  });
  const tick = async () => {
    dog.engine.evaluate(run);
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
  };
  try {
    await tick();
    if (transition) {
      await transition();
      await tick();
    }
  } finally {
    dog.stop();
  }
  expect(plans).toHaveLength(1);
  return () => main(plans[0]!);
}

for (const status of ["skipped", "stopped"]) {
  const stop = () => node("update", status, ...(status === "stopped" ? ["--force"] : []));
  test(`a ${status} node rejects a stale takeover retry`, async () => {
    const f = await setup();
    const retry = await watchdogRetry(f.home);
    await stop();
    const before = f.read();
    expect(before).toMatchObject({ status, result: f.first, attempts: [] });
    const rc = await retry();
    f.unchanged(before);
    expect(rc).not.toBe(0);
  });

  test(`advance cannot retry a due error ${status} during the load wait`, async () => {
    const f = await setup();
    spyOn(load, "waitForLoad").mockImplementationOnce(async () => { await stop(); return null; });
    await advance();
    expect(f.read().status).toBe(status);
    expect(f.read().result).toEqual(f.first);
    expect(f.read().attempts).toEqual([]);
    expect(f.retries()).toEqual([]);
    expect(f.starts).not.toHaveBeenCalled();
  });

  test(`explicit manual retry still starts a ${status} node`, async () => {
    const f = await setup();
    await stop();
    await node("retry");
    f.started();
  });
}

for (const route of ["takeover", "advance"]) {
  test(`${route} cannot reuse an old plan for a different, also due error attempt`, async () => {
    const f = await setup();
    const retry = route === "takeover" ? await watchdogRetry(f.home) : advance;
    const replace = async () => {
      await node("update", "waiting");
      await result("second result");
      await node("update", "error", "--error", "4 failures in 2 files");
      f.due();
    };
    if (route === "takeover") { await replace(); }
    else { spyOn(load, "waitForLoad").mockImplementationOnce(async () => { await replace(); return null; }); }
    await retry();
    expect(f.starts).not.toHaveBeenCalled();
    expect(f.retries()).toEqual([]);
    expect(f.read().attempts).toHaveLength(1);
    expect(f.read()).toMatchObject({ status: "error", result: { summary: "second result" }, attempts: [{ result: f.first }] });
  });

  test(`${route} starts an eligible error exactly once`, async () => {
    const f = await setup();
    const retry = route === "takeover" ? await watchdogRetry(f.home) : advance;
    expect(await retry()).toBe(0);
    f.started();
  });
}

test("advance cannot retry an error rescheduled during the load wait", async () => {
  const f = await setup();
  const later = "2100-01-01T00:00:00Z";
  spyOn(load, "waitForLoad").mockImplementationOnce(async () => { f.due(later); return null; });
  await advance();
  expect(f.starts).not.toHaveBeenCalled();
  expect(f.retries()).toEqual([]);
  expect(f.read()).toMatchObject({ status: "error", next_retry_at: later, result: f.first, attempts: [] });
});

// The other writer wins the run lock after the retry's initial read, before it can archive.
function beforeReset(action: () => Promise<void>) {
  const acquire = locks.acquireLock;
  const lock = spyOn(locks, "acquireLock").mockImplementation(async (...args) => {
    if (args[1] === `run-${run}`) {
      lock.mockRestore();
      await action();
    }
    return acquire(...args);
  });
}

test("takeover rechecks a hold committed just before the retry mutation acquires the run lock", async () => {
  const f = await setup();
  const retry = await watchdogRetry(f.home);
  beforeReset(hold);
  const rc = await retry();
  expect(f.starts).not.toHaveBeenCalled();
  expect(f.retries()).toEqual([]);
  expect(f.read()).toMatchObject({ status: "error", hold: "operator review", result: f.first, attempts: [] });
  expect(rc).not.toBe(0);
});

test("a refused takeover reset must not dispatch a competing writer's waiting attempt", async () => {
  const f = await setup();
  const retry = await watchdogRetry(f.home);
  beforeReset(() => node("update", "waiting"));
  const rc = await retry();
  expect(f.starts).not.toHaveBeenCalled();
  expect(f.retries()).toEqual([]);
  expect(f.read().attempts).toHaveLength(1);
  expect(f.read()).toMatchObject({ status: "waiting", job_id: null, attempts: [{ result: f.first }] });
  expect(rc).not.toBe(0);
});

test("advance leaves a temporary hold and the failed result intact", async () => {
  const f = await setup("error", true);
  expect(await main(["run", "sync", run, "--no-retry"])).toBe(0);
  const before = f.read();
  expect(before.temp_hold.kind).toBe("manual");
  await advance();
  f.unchanged(before);
});

function beforeStart(action: () => Promise<void>) {
  const loadEnv = spawn.loadEnv;
  spyOn(spawn, "loadEnv").mockImplementationOnce(async (...args) => {
    await action();
    return loadEnv(...args);
  });
}

for (const [name, action] of [["legacy hold", hold], ["temporary hold", tempHold]] as const) {
  test(`a ${name} after the waiting read cancels the start without a second reset`, async () => {
    const f = await setup();
    const retry = await watchdogRetry(f.home);
    beforeStart(async () => {
      expect(f.read().status).toBe("waiting");
      await action();
    });
    const rc = await retry();
    expect(f.starts).not.toHaveBeenCalled();
    expect(f.read().attempts).toHaveLength(1);
    expect(f.read()).toMatchObject({ status: "waiting", job_id: null, attempts: [{ result: f.first }] });
    expect(f.read().hold ?? f.read().temp_hold?.reason).toContain("review");
    expect(f.retries().map(event => event.kind)).toEqual(["retry"]);
    expect(rc).not.toBe(0);
  });
}

test("a new waiting attempt cannot inherit the previous retry's start", async () => {
  const f = await setup();
  const retry = await watchdogRetry(f.home);
  beforeStart(async () => {
    expect(f.read().status).toBe("waiting");
    await result("second result");
    await node("update", "error", "--error", "another failure");
    await node("update", "waiting");
  });
  const rc = await retry();
  expect(f.starts).not.toHaveBeenCalled();
  expect(f.read().attempts).toHaveLength(2);
  expect(f.read()).toMatchObject({ status: "waiting", job_id: null, attempts: [{ result: f.first }, { result: { summary: "second result" } }] });
  expect(f.retries().map(event => event.kind)).toEqual(["retry"]);
  expect(rc).not.toBe(0);
});

test("a done early-end plan cannot retry a due error on the same attempt", async () => {
  const f = await setup("waiting");
  const retry = await watchdogRetry(f.home, () => node("update", "done"));
  await node("update", "error", "--force", "--error", "ended early without handoff");
  f.due();
  const before = f.read();
  const rc = await retry();
  f.unchanged(before);
  expect(rc).not.toBe(0);
});

test("automatic early-end recovery can retry an unverified done node without a handoff", async () => {
  const f = await setup("waiting");
  const retry = await watchdogRetry(f.home, () => node("update", "done"));
  expect(await retry()).toBe(0);
  f.started();
  expect(f.read().resumes).toBe(1);
  expect(f.retries().map(event => event.kind)).toEqual(["resumed", "retry"]);
});
