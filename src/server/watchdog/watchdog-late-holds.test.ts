// test-tier: slow (real conditional writes in disposable runs; no dispatch of workers)
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";

import { nodeStateKey } from "../../shared/node-state-key";
import { TempHome } from "../test-support/temp-home";
import { LOST_AFTER_MS, spawnWatchdogDispatch, STARTING_AFTER_MS, TAKEOVER_MAX_ATTEMPTS, WatchdogService } from "./watchdog-service";

const stateFile = "runs/r/state.json";
const saved = { ...process.env };
let home: TempHome;
afterEach(() => {
  process.env = { ...saved };
  home.dispose();
});

type Rule = "lost" | "starting" | "started" | "replace" | "block";
type Race = "hold" | "fast-clear" | "stale" | "ambiguous";

function fixture(rule: Rule, race: Race = "hold") {
  home = TempHome.create();
  process.env.HARNESS_ORCH_HOME = home.path;
  process.env.ORCH_EVENT_ADVANCE = "0";
  process.env.ORCH_OWNER_FILL = "0";
  delete process.env.ORCH_DISPATCH;
  let now = Date.now();
  const takeover = rule === "replace" || rule === "block";
  const id = rule === "block" ? "n-r2" : "n";
  const node = {
    id, state_epoch: "1.2", status: takeover ? "error" : "running",
    error: takeover ? "worker stopped" : null,
    attempts: Array.from({ length: takeover ? TAKEOVER_MAX_ATTEMPTS : 0 }, () => ({ error: "failed" })),
    job_id: takeover ? null : "j", seg_open: rule === "started" || rule === "starting",
    dispatched_at: new Date(now - STARTING_AFTER_MS - 1000).toISOString(), started_at: null,
    hold: null as string | null,
  };
  if (rule === "started") home.write("jobs/j/pid", "123");
  const original = { run_id: "r", status: "running", auto_dispatch: false, nodes: [node], edges: [], node_serial: 1 };
  const write = (hold: string | null, epoch = node.state_epoch) => home.write(stateFile, JSON.stringify({
    ...original, nodes: [{ ...node, hold, state_epoch: epoch }],
  }));
  write(null);
  const read = (): typeof original => JSON.parse(home.read(stateFile));
  const calls: string[][] = [];
  const errors: string[] = [];
  const results: number[] = [];
  const create = (): WatchdogService => new WatchdogService(home.path, {
    now: () => new Date(now), health: () => null, pidAlive: () => true, watchAlive: () => true,
    log: line => { if (line.includes(" failed:")) errors.push(line); },
    run: async (args, path) => {
      if (args[0] !== "node" || args[2] !== "r") return 0;
      if (args[1] === "tell" && args[4]?.startsWith(`Node ${id} is blocked-user`)) {
        calls.push(args);
        return 0;
      }
      if (args[3] !== id) return 0;
      calls.push(args);
      if (args[1] === "retry") return 0; // Count starts without launching a worker.
      if (calls.length === 1) {
        if (race === "ambiguous") return 2;
        write("operator review", race === "stale" ? "1.3" : node.state_epoch);
      }
      const rc = await spawnWatchdogDispatch(args, path);
      results.push(rc);
      if (race === "fast-clear" && calls.length === 1) write(null);
      // A second service can observe the published block before this command returns.
      if (rule === "block" && rc === 0) await tick(create());
      return rc;
    },
  });
  async function tick(dog: WatchdogService): Promise<void> {
    dog.inspect("r", read());
    while (dog.inflight.size) await Promise.all([...dog.inflight]);
    expect(errors).toEqual([]);
    now += LOST_AFTER_MS + 1;
  }
  async function inspectTwice(): Promise<void> {
    const dog = create();
    await tick(dog);
    await tick(dog); // lost needs two observations of the same dead owner.
  }
  return { create, tick, inspectTwice, node, original, read, calls, results, release: () => write(null) };
}

for (const rule of ["lost", "starting", "started", "replace", "block"] as const) {
  test(`${rule}: late hold refuses the write; release and restart recover only once`, async () => {
    const f = fixture(rule);
    await f.inspectTwice();
    await f.inspectTwice();
    const [first = []] = f.calls;
    expect(f.calls).toHaveLength(1);
    expect(first.slice(-2)).toEqual(["--expected-state", nodeStateKey(f.node)]);
    expect(f.read().nodes).toEqual([{ ...f.node, hold: "operator review" }]);
    expect(existsSync(home.resolve("runs/r/events.jsonl"))).toBe(false);
    f.release();
    await f.inspectTwice();
    const writes = f.calls.filter(args => ["update", "started", "replace"].includes(args[1] ?? ""));
    expect(writes).toEqual([first, first]);
    expect(f.results.at(-1)).toBe(0);
    const retried = rule === "lost" || rule === "starting";
    expect(f.calls.filter(args => args[1] === "retry")).toHaveLength(retried ? 1 : 0);
    expect(f.calls.filter(args => args[1] === "tell")).toHaveLength(rule === "block" ? 1 : 0);
    const state = f.read();
    if (retried) expect(state.nodes[0]?.status).toBe("error");
    if (rule === "started") expect(typeof state.nodes[0]?.started_at).toBe("string");
    if (rule === "replace") expect(state.nodes.map(n => n.status)).toEqual(["covered", "waiting"]);
    if (rule === "block") expect(state.nodes[0]?.status).toBe("blocked-user");

    const count = f.calls.length;
    await f.inspectTwice();
    // Replay even the original eligible snapshot. A successful claim must survive restart.
    home.write(stateFile, JSON.stringify(f.original));
    await f.inspectTwice();
    expect(f.calls).toHaveLength(count);
  });
}

test("production dispatch reports a locked refusal even when the hold clears before the callback", async () => {
  const f = fixture("started", "fast-clear");
  await f.tick(f.create());
  expect(f.read().nodes[0]?.hold).toBeNull();
  expect(f.read().nodes[0]?.started_at).toBeNull();
  await f.inspectTwice();
  expect(f.calls).toHaveLength(2);
  expect(typeof f.read().nodes[0]?.started_at).toBe("string");
});

for (const race of ["ambiguous", "stale"] as const) {
  test(`${race} failure does not free a claim`, async () => {
    const f = fixture("starting", race);
    await f.tick(f.create());
    if (race === "stale") {
      expect(f.results).toEqual([2]); // unrelated production diagnostic: stale automatic recovery
      expect(f.read().nodes[0]).toMatchObject({ state_epoch: "1.3", status: "running" });
    }
    f.release();
    await f.inspectTwice();
    expect(f.calls).toHaveLength(1);
  });
}

test("a failed block cannot suppress the same question when another writer publishes it", async () => {
  const f = fixture("block", "ambiguous");
  await f.tick(f.create());
  const reason = f.calls[0]?.[6];
  expect(reason).toContain("replacement n-r2 failed");
  home.write(stateFile, JSON.stringify({ ...f.original, nodes: [{ ...f.node, status: "blocked-user", needs_user: reason }] }));
  await f.inspectTwice();
  await f.inspectTwice();
  expect(f.calls.map(args => args[1])).toEqual(["update", "tell"]);
});

test("a refused update does not release a retry already spent by another action", async () => {
  const f = fixture("starting");
  const path = "watchdog/r/claims/retry-n";
  home.write(path, "already used");
  await f.inspectTwice();
  f.release();
  await f.inspectTwice();
  expect(f.calls.map(args => args[1])).toEqual(["update", "update"]);
  expect(home.read(path)).toBe("already used");
});
