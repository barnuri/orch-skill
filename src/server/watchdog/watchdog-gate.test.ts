// test-tier: slow (fake-dispatch processes)
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, utimesSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { Database } from "bun:sqlite";

import { TempHome } from "../test-support/temp-home";
import { orchestratorAbsent, WatchdogService } from "./watchdog-service";
import { holdsSession, makeSessionIdle, orchestratorIdleMinutes } from "./session-idle";

const FAKE = resolve(import.meta.dir, "../test-support/fake-dispatch.ts");
let prev: string | undefined;
beforeAll(() => { prev = process.env["ORCH_DISPATCH"]; process.env["ORCH_DISPATCH"] = FAKE; });
afterAll(() => { if (prev === undefined) delete process.env["ORCH_DISPATCH"]; else process.env["ORCH_DISPATCH"] = prev; });

const RUN = "gt1";
const nodes = (a = "done") => [{ id: "a", status: a }];

function fixture(idle = false) {
  const home = TempHome.create();
  const dog = new WatchdogService(home.path, { now: () => new Date(), log: () => undefined, health: () => null, pidAlive: () => true, sessionIdle: () => idle });
  const set = (ns: unknown[], patch: Record<string, unknown> = {}) => home.write(`runs/${RUN}/state.json`, JSON.stringify({ run_id: RUN, status: "running", nodes: ns, edges: [], coordinator: { session_id: "s", transport: "herdr" }, harness_session: "s", ...patch }));
  const tick = async () => { dog.engine.evaluate(RUN); await Promise.all([...dog.inflight, ...dog.engine.inflight]); };
  const calls = (prefix: string) => (existsSync(home.resolve("fake-dispatch.actions")) ? readFileSync(home.resolve("fake-dispatch.actions"), "utf8").split("\n") : []).filter((l) => l.startsWith(prefix));
  return { dog, home, set, tick, gateCalls: () => calls("run gate"), tellCalls: () => calls("node tell") };
}

describe("watchdog close step with open requirements", () => {
  test("settled nodes with an open requirement do not ping 'all nodes settled'; the ping names the requirement", async () => {
    const f = fixture(false);
    f.set(nodes());
    f.home.write(`runs/${RUN}/requirements.json`, JSON.stringify({ requirements: [{ id: "R2", status: "open", nodes: [], text: "x" }] }));
    await f.tick();
    await f.tick();
    expect(f.tellCalls().some((c) => /all nodes settled/.test(c))).toBe(false);
    expect(f.tellCalls().some((c) => /requirements open: R2 \(open\)/.test(c))).toBe(true);
  });
});

describe("watchdog close step without a gate node", () => {
  test("a present orchestrator gets one message when every node is settled, not a verify run", async () => {
    const f = fixture(false);
    f.set(nodes());
    await f.tick();
    await f.tick();
    expect(f.gateCalls()).toEqual([]);
    expect(f.tellCalls().length).toBe(1);
    expect(f.tellCalls()[0]).toMatch(/all nodes settled: run verify and finish/);
  });
  test("an absent orchestrator (closed session) gets `run gate` once: the watchdog verifies and finishes itself", async () => {
    const f = fixture(true);
    f.set(nodes());
    await f.tick();
    await f.tick();
    expect(f.gateCalls()).toEqual([`run gate ${RUN}`]);
    expect(f.tellCalls()).toEqual([]);
  });
  test("does nothing while a node is open or the run is not running", async () => {
    const f = fixture(true);
    f.set(nodes("running"));
    await f.tick();
    f.set(nodes(), { status: "done" });
    await f.tick();
    expect(f.gateCalls()).toEqual([]);
    expect(f.tellCalls()).toEqual([]);
  });
  test("repeats only when the settled nodes changed", async () => {
    const f = fixture(true);
    f.set(nodes());
    await f.tick();
    await f.tick();
    expect(f.gateCalls().length).toBe(1);
    f.set([{ id: "a", status: "done", result: { verdict: "full" } }]);
    await f.tick();
    expect(f.gateCalls().length).toBe(2);
  });
});

describe("session-only orchestrator", () => {
  const st = { coordinator: { session_id: "s", transport: "herdr" }, harness_session: "s" };
  test("registered and active session is absent only when idle", () => {
    expect(orchestratorAbsent(st, () => false, () => false)).toBe(false);
    expect(orchestratorAbsent(st, () => false, () => true)).toBe(true);
  });
  test("idle needs old db time, old activity and no live process", () => {
    const home = TempHome.create();
    const dbPath = join(home.path, "oc.db");
    const db = new Database(dbPath);
    db.run("create table session_v2 (id text primary key, time_updated integer)");
    const now = Date.parse("2026-11-25T12:00:00Z");
    db.run("insert into session_v2 values ('old', ?), ('fresh', ?), ('held', ?)", [now - 3_600_000, now - 60_000, now - 3_600_000]);
    db.close();
    const idle = makeSessionIdle(home.path, { now: () => new Date(now), dbPath, processArgs: () => ["opencode --standalone -s held"] });
    expect(idle("old")).toBe(true);
    expect(idle("fresh")).toBe(false);
    expect(idle("held")).toBe(false);
    mkdirSync(join(home.path, "activity"), { recursive: true });
    writeFileSync(join(home.path, "activity", "old.json"), "{}");
    utimesSync(join(home.path, "activity", "old.json"), new Date(now - 60_000), new Date(now - 60_000));
    expect(idle("old")).toBe(false);
  });
  test("setting orchestrator_idle_minutes, default 30; process match ignores job-run", () => {
    const home = TempHome.create();
    expect(orchestratorIdleMinutes(home.path)).toBe(30);
    home.write("profiles.json", JSON.stringify({ settings: { orchestrator_idle_minutes: 5 } }));
    expect(orchestratorIdleMinutes(home.path)).toBe(5);
    expect(holdsSession(["bun cli.ts job-run opencode s1"], "s1")).toBe(false);
    expect(holdsSession(["opencode --session s1"], "s1")).toBe(true);
  });
});

describe("watchdog settled reminders dedupe", () => {
  const reqs = (f: ReturnType<typeof fixture>, list: Array<{ id: string; status: string; reopened?: number; nodes?: string[] }>) =>
    f.home.write(`runs/${RUN}/requirements.json`, JSON.stringify({ requirements: list.map((r) => ({ nodes: [], text: "x", ...r })) }));
  const nd = (extra: Record<string, unknown> = {}) => [{ id: "a", status: "done", ...extra }];

  test("heartbeat and note churn does not repeat the message", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open" }]);
    f.set(nd({ last_ping: "t1" })); await f.tick();
    f.set(nd({ last_ping: "t2", note: "x" })); await f.tick();
    expect(f.tellCalls().length).toBe(1);
  });
  test("a restart does not repeat the last notification", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open" }]);
    f.set(nd()); await f.tick();
    const dog2 = new WatchdogService(f.home.path, { now: () => new Date(), log: () => undefined, health: () => null, pidAlive: () => true, sessionIdle: () => false });
    dog2.engine.evaluate(RUN); await Promise.all([...dog2.inflight, ...dog2.engine.inflight]);
    expect(f.tellCalls().length).toBe(1);
  });
  test("a new open requirement wakes; A-B-A notifies again", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open" }]);
    f.set(nd()); await f.tick();
    reqs(f, [{ id: "R1", status: "open" }, { id: "R2", status: "open" }]); await f.tick();
    reqs(f, [{ id: "R1", status: "open" }]); await f.tick();
    expect(f.tellCalls().length).toBe(3);
  });
  test("an unrelated settled node does not repeat; an actionable status change wakes", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open", nodes: ["a"] }, { id: "R2", status: "open" }]);
    f.set(nd()); await f.tick();
    f.set([...nd(), { id: "b", status: "done" }]); await f.tick();
    expect(f.tellCalls().length).toBe(1);
    f.set([{ id: "a", status: "done" }, { id: "b", status: "done", attempts: [{}] }]); await f.tick();
    expect(f.tellCalls().length).toBe(1);
    reqs(f, [{ id: "R1", status: "implemented", nodes: ["a"] }, { id: "R2", status: "implemented" }]); await f.tick();
    expect(f.tellCalls().length).toBe(2);
  });
  test("an old all-closed settled.json signature survives upgrade for a fresh instance", async () => {
    const f = fixture(false); f.set(nd());
    const { createHash } = await import("node:crypto");
    const sig = createHash("sha1").update(JSON.stringify([false, [["a", "done", 0, ""]], []])).digest("hex");
    f.home.write(`watchdog/${RUN}/settled.json`, JSON.stringify({ sig, at: "x" }));
    await f.tick();
    expect(f.tellCalls().length).toBe(0);
  });
  test("a linked node retry, completion and verdict wake", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open", nodes: ["a", "b"] }]);
    f.home.write(`runs/${RUN}/out/b/handoff.md`, "done"); // a real finished node has a handoff, else checkHandoff retries it and the busy guard defers the gate
    f.set([{ id: "a", status: "done" }, { id: "b", status: "skipped" }]); await f.tick();
    expect(f.tellCalls().length).toBe(1);
    f.set([{ id: "a", status: "done" }, { id: "b", status: "done" }]); await f.tick();
    expect(f.tellCalls().length).toBe(2);
    f.set([{ id: "a", status: "done", attempts: [{}] }, { id: "b", status: "done" }]); await f.tick();
    expect(f.tellCalls().length).toBe(3);
    f.set([{ id: "a", status: "done", attempts: [{}], result: { verdict: "partial" } }, { id: "b", status: "done" }]); await f.tick();
    expect(f.tellCalls().length).toBe(4);
  });
  test("a requirement reopened without an intermediate closed tick wakes", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open" }, { id: "R2", status: "open" }]);
    f.set(nd()); await f.tick();
    reqs(f, [{ id: "R1", status: "open", reopened: 1 }, { id: "R2", status: "open" }]); await f.tick();
    expect(f.tellCalls().length).toBe(2);
    await f.tick();
    expect(f.tellCalls().length).toBe(2);
  });
  test("no open requirements and no coordinator still runs the gate once", async () => {
    const f = fixture(true);
    f.set(nd(), { coordinator: null, harness_session: null }); await f.tick(); await f.tick();
    expect(f.gateCalls().length + f.tellCalls().length).toBeGreaterThan(0);
  });

  const custom = (run: (args: string[]) => Promise<number>, idle = false) => {
    const home = TempHome.create();
    const dog = new WatchdogService(home.path, { now: () => new Date(), log: () => undefined, health: () => null, pidAlive: () => true, sessionIdle: () => idle, run: (async (args: string[]) => run(args)) as never });
    home.write(`runs/${RUN}/state.json`, JSON.stringify({ run_id: RUN, status: "running", nodes: nd(), edges: [], coordinator: { session_id: "s", transport: "herdr" }, harness_session: "s" }));
    home.write(`runs/${RUN}/requirements.json`, JSON.stringify({ requirements: [{ id: "R1", status: "open", nodes: [], text: "x" }] }));
    const tick = async () => { dog.engine.evaluate(RUN); await Promise.all([...dog.inflight, ...dog.engine.inflight]); };
    return { home, tick };
  };
  test("a thrown or nonzero delivery is retried; a later success stops", async () => {
    let n = 0;
    const f = custom(async (a) => { if (a[1] !== "tell") return 0; n++; if (n === 1) throw new Error("boom"); return n === 2 ? 1 : 0; });
    await f.tick(); await f.tick(); await f.tick(); await f.tick();
    expect(n).toBe(3);
  });
  test("an overlapping tick does not deliver twice", async () => {
    let n = 0;
    const f = custom(async (a) => { if (a[1] === "tell") { n++; await new Promise((r) => setTimeout(r, 50)); } return 0; });
    f.tick(); await f.tick(); await f.tick();
    expect(n).toBe(1);
  });
  test("result timestamps do not wake; idle flip with open requirements does not wake", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open" }]);
    f.set([{ id: "a", status: "done", result: { verdict: "full", at: "t1" } }]); await f.tick();
    f.set([{ id: "a", status: "done", result: { verdict: "full", at: "t2" } }]); await f.tick();
    expect(f.tellCalls().length).toBe(1);
    const g = fixture(true); reqs(g, [{ id: "R1", status: "open" }]);
    g.set(nd()); await g.tick(); g.set(nd(), { coordinator: null, harness_session: null }); await g.tick();
    expect(g.tellCalls().length).toBe(1);
  });
  test("a requirements-only edit triggers evaluation in the real engine", async () => {
    const f = fixture(false); reqs(f, [{ id: "R1", status: "open" }]);
    f.set(nd()); f.dog.engine.sweep(); await Promise.all([...f.dog.inflight, ...f.dog.engine.inflight]);
    expect(f.tellCalls().length).toBe(1);
    reqs(f, [{ id: "R1", status: "open" }, { id: "R2", status: "open" }]); // no state.json write: only the file watcher can wake it
    for (let i = 0; i < 40 && f.tellCalls().length < 2; i++) { await Bun.sleep(50); }
    await Promise.all([...f.dog.inflight, ...f.dog.engine.inflight]);
    f.dog.engine.stop();
    expect(f.tellCalls().length).toBe(2);
  });
});
