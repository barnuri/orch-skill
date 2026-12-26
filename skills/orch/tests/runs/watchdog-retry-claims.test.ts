import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { WatchdogService } from "../../../../src/server/watchdog/watchdog-service";
import * as spawn from "../../core/adapters/spawn.ts";
import { main } from "../../core/cli.ts";
import * as repo from "../../core/runs/repo.ts";
import * as locks from "../../core/state/lock.ts";
import { autoCleanup, cleanEnv, events, nodeOf, seedHome } from "../helpers";

autoCleanup();
const run = "claims";
const id = "worker";
const originalEnv = process.env;
const takeover = "4 failures in 2 files";
const wake = "ended early without handoff";

afterEach(() => {
  setSystemTime();
  mock.restore();
  process.env = originalEnv;
});

async function node(command: string, ...args: string[]) {
  expect(await main(["node", command, run, id, ...args])).toBe(0);
}

const fail = (error: string) => node("update", "error", "--error", error);

// Let the competing writer acquire the real run lock after retry has prepared its reset.
function beforeReset(write: () => Promise<void>) {
  const acquire = locks.acquireLock;
  const lock = spyOn(locks, "acquireLock").mockImplementation(async (...args) => {
    if (args[1] === `run-${run}`) {
      lock.mockRestore();
      await write();
    }
    return acquire(...args);
  });
}

async function race(error: string, boundary: "before read" | "reset lock", write: () => Promise<void>) {
  const home = seedHome();
  process.env = cleanEnv({
    HOME: home, HARNESS_ORCH_HOME: home, ORCH_EVENT_ADVANCE: "0", ORCH_OWNER_FILL: "0",
    ORCH_AUTO_DISPATCH: "1", ORCH_AUTO_RETRY_BASE_SECS: "15", ORCH_LOAD_GATE: "1", ORCH_LOAD_FILE: join(home, "load"),
  });
  await Bun.write(join(home, "load"), "0");
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network request"));
  spyOn(repo, "gitToplevel").mockReturnValue(home);
  spyOn(process.stdout, "write").mockReturnValue(true);
  const starts = spyOn(spawn, "spawnNode").mockResolvedValue({ jobId: "offline" });
  const read = () => nodeOf(home, run, id);
  const snapshot = () => ({ node: read(), events: events(home, run), starts: starts.mock.calls.length });
  const claimed = (key: string) => existsSync(join(home, "watchdog", run, "claims", key));
  expect(await main(["run", "start", run, "--id", run])).toBe(0);
  await node("add", "work", "--profile", error === wake ? "opencode-default" : "claude-default", "--prompt", "verify work");
  await node("result", "--verdict", "partial", "--summary", "first", "--follow-up", "inspect");
  await node("update", "error", "--error", error, ...(error === wake ? ["--owner", "ses_dummy"] : []));
  setSystemTime(Date.parse(read().next_retry_at) + 1000);
  const codes: number[] = [];
  let prior: ReturnType<typeof snapshot> | undefined;
  const claims = error === takeover ? ["takeover-worker@0"] : error === wake ? ["unverified-worker@0"] : ["infra-worker@0", "retry-worker"];
  const compete = async () => {
    for (const key of claims) { expect(claimed(key)).toBe(true); }
    await write();
    prior = snapshot();
  };
  // A new service for each tick must see the persisted claims, not in-memory state.
  async function tick() {
    const dog = new WatchdogService(home, {
      health: () => null, engineStart: async () => 0, sessionAlive: () => false,
      run: async args => {
        if (args[0] !== "node" || args[1] !== "retry") { return 0; }
        if (!prior) {
          if (boundary === "reset lock") { beforeReset(compete); }
          else { await compete(); }
        }
        process.env.ORCH_EVENT_BY = "watchdog";
        const rc = await main(args);
        codes.push(rc);
        return rc;
      },
    });
    try {
      dog.engine.evaluate(run);
      await Promise.all([...dog.inflight, ...dog.engine.inflight]);
    } finally {
      dog.stop();
    }
  }
  await tick();
  expect(prior).toMatchObject({ node: { attempt_count: 0, result: { summary: "first" } }, starts: 0 });
  expect(snapshot()).toEqual(prior);
  return { claims, claimed, codes, tick, read, snapshot, starts, prior };
}

for (const boundary of ["before read", "reset lock"] as const) {
  for (const [rule, error] of [
    ["takeover", takeover],
    ["infra", "process died"],
    ["wake", wake],
  ] as const) {
    test(`${rule} releases its claims after a same-error reschedule at ${boundary}`, async () => {
      const f = await race(error, boundary, () => fail(error));
      expect(f.codes).toEqual([75]);
      for (const key of f.claims) { expect(f.claimed(key)).toBe(false); }
      const due = Date.parse(f.read().next_retry_at);
      expect(due).toBeGreaterThan(Date.now());
      await f.tick();
      expect(f.snapshot()).toEqual(f.prior);
      expect(f.codes).toEqual([75]);
      setSystemTime(due + 1000);
      await f.tick();
      await f.tick();
      expect(f.codes).toEqual([75, 0]);
      expect(f.starts).toHaveBeenCalledTimes(1);
      expect(f.snapshot().events.filter(event => event.kind === "retry")).toHaveLength(1);
      expect(f.read().attempts).toHaveLength(1);
      expect(f.read()).toMatchObject({ status: "running", job_id: "offline", attempts: [{ error, result: { summary: "first" } }] });
    });
  }

  for (const [name, write] of [
    ["different error", () => fail("different failure")],
    ["held reschedule", async () => { await fail(takeover); await node("update", "--hold", "operator"); }],
  ] as const) {
    test(`takeover keeps the claim for a ${name} at ${boundary}`, async () => {
      const f = await race(takeover, boundary, write);
      expect(f.codes).toEqual([2]);
      expect(f.claimed("takeover-worker@0")).toBe(true);
    });
  }
}

test("multiple same-error rewrites never authorize a stale retry, even when already due", async () => {
  const f = await race(takeover, "before read", async () => {
    await fail(takeover);
    await fail(takeover);
    setSystemTime(Date.now() + 60_000);
  });
  expect(f.codes).toEqual([75]);
  expect(Date.parse(f.read().next_retry_at)).toBeLessThan(Date.now());
  await f.tick();
  expect(f.codes).toEqual([75, 0]);
  expect(f.starts).toHaveBeenCalledTimes(1);
});

test("an intervening result breaks the same-error reschedule chain", async () => {
  const f = await race(takeover, "before read", async () => {
    await fail(takeover);
    await node("result", "--verdict", "full", "--summary", "first");
    await fail(takeover);
  });
  expect(f.codes).toEqual([2]);
  expect(f.claimed("takeover-worker@0")).toBe(true);
});
