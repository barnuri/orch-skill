// test-tier: slow (fake-dispatch processes)
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, utimesSync } from "node:fs";
import { resolve } from "node:path";

import type { RunHealth } from "../../shared/types/run-health";
import type { WatchdogAction } from "../../shared/types/watchdog";
import { TempHome } from "../test-support/temp-home";
import { ensureMonitors } from "../health/health-watcher";
import { actionsLog, EARLY_END_MESSAGE, isCliSourceError, isInfraError, orchestratorAbsent, WatchdogService } from "./watchdog-service";

const FAKE = resolve(import.meta.dir, "../test-support/fake-dispatch.ts");
let prevDispatch: string | undefined;
beforeAll(() => {
  prevDispatch = process.env["ORCH_DISPATCH"];
  process.env["ORCH_DISPATCH"] = FAKE;
});
afterAll(() => {
  if (prevDispatch === undefined) {
    delete process.env["ORCH_DISPATCH"];
  } else {
    process.env["ORCH_DISPATCH"] = prevDispatch;
  }
});

type Node = Record<string, unknown> & { id: string; status: string };

const retryError = (id: string, attempt = 0) => `node retry r1 ${id} --auto --expected-attempt ${attempt} --expected-status error --expected-state 0.0:error:${attempt}:`;
const retryLost = "node retry r1 a --auto --expected-attempt 0 --expected-status error --expected-state 0.1:error:0:j1";
const retryDone = (id: string, attempt: number) => `node retry r1 ${id} --auto --expected-attempt ${attempt} --expected-status done --expected-state 0.0:done:${attempt}: --early-end ${EARLY_END_MESSAGE}`;

const T0 = Date.parse("2026-11-16T10:00:00Z");

function stateOf(nodes: Node[], patch: Record<string, unknown> = {}, runId = "r1"): string {
  // A reachable orchestrator by default, so takeover (for an absent one) stays out of these rule tests.
  return JSON.stringify({ run_id: runId, status: "running", nodes, edges: [], coordinator: { pane_id: "p0", unreachable: null }, ...patch });
}

interface Fixture {
  home: TempHome;
  dog: WatchdogService;
  clock: { ms: number };
  set(nodes: Node[], patch?: Record<string, unknown>): void;
  tick(): Promise<void>;
  actions(): string[];
  starts(): string[];
  log(): WatchdogAction[];
  ruleActions(): string[];
}

function fixture(opts: { health?: RunHealth | null; alive?: boolean; run?: string; watch?: boolean } = {}): Fixture {
  const runId = opts.run ?? "r1";
  const home = TempHome.create();
  const clock = { ms: T0 };
  const dog = new WatchdogService(home.path, {
    now: () => new Date(clock.ms),
    log: () => undefined,
    health: () => opts.health ?? null,
    pidAlive: () => opts.alive ?? true,
    watchAlive: () => opts.watch ?? true,
  });
  const lines = (name: string): string[] => {
    const f = home.resolve(name);
    return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l !== "") : [];
  };
  return {
    home,
    dog,
    clock,
    set: (nodes, patch) => home.write(`runs/${runId}/state.json`, stateOf(nodes, patch, runId)),
    tick: async () => {
      dog.engine.evaluate(runId);
      await Promise.all([...dog.inflight, ...dog.engine.inflight]);
    },
    actions: () => lines("fake-dispatch.actions"),
    starts: () => lines("fake-dispatch.calls"),
    log: () => (existsSync(actionsLog(home.path)) ? readFileSync(actionsLog(home.path), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as WatchdogAction) : []),
    ruleActions: () => lines("fake-dispatch.actions").filter((x) => !x.startsWith("node tell") || !x.includes("--from watchdog")),
  };
}

function health(nodes: { id: string; health: RunHealth["nodes"][number]["health"]; idle_min?: number }[]): RunHealth {
  return {
    run: "r1",
    at: "",
    max_parallel: 4,
    running: 1,
    slots: 3,
    nodes: nodes.map((n) => ({ id: n.id, status: "running", health: n.health, owner_id: null, last_activity: null, idle_min: n.idle_min ?? null, note: null })),
    ready: [],
    changes: [],
  };
}

test("an orchestrator session stays authoritative while its pane is temporarily unreachable", () => {
  expect(orchestratorAbsent({ harness_session: "ses_current", coordinator: { session_id: "ses_current", unreachable: { reason: "gone" } } })).toBe(false);
  expect(orchestratorAbsent({ harness_session: "ses_current", coordinator: { session_id: "ses_old", unreachable: { reason: "gone" } } })).toBe(true);
});

describe("watchdog", () => {
  test("flags clear once their cause is gone, even without a new state change", async () => {
    const f = fixture();
    f.home.write("watchdog/r1/claims/retry-a", "x\n");
    f.set([{ id: "a", status: "running" }]);
    await f.tick();
    f.set([{ id: "a", status: "error", error: "process died", attempts: [] }]);
    await f.tick();
    expect(f.dog.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["a:infra-retry"]);
    f.set([{ id: "a", status: "running", attempts: [{}] }]);
    expect(f.dog.status().flags).toEqual([]);
    f.home.dispose();
  });

  test("a node synced directly to ended-early error gets handoff recovery", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "running", attempts: [] }]);
    await f.tick();
    f.set([{ id: "a", status: "error", error: "ended early without handoff", attempts: [] }]);
    await f.tick();
    expect(f.actions()).toContain(`${retryError("a")} --early-end ${EARLY_END_MESSAGE}`);
    f.home.dispose();
  });

  describe("missed early-end transition", () => {
    const early = (extra: Record<string, unknown> = {}): Node => ({ id: "a", status: "error", error: "ended early without handoff", attempts: [], ...extra });
    const retries = (f: Fixture): string[] => f.actions().filter((x) => x.startsWith("node retry"));
    test("before: first sight as error; after: recovered on the first tick, once per attempt", async () => {
      const f = fixture();
      f.set([early({ next_retry_at: new Date(T0 - 1000).toISOString() })]);
      await f.tick();
      await f.tick();
      expect(retries(f)).toEqual([`${retryError("a")} --early-end --wake ${EARLY_END_MESSAGE}`]);
      f.set([early({ attempts: [{}], next_retry_at: new Date(T0 - 1000).toISOString() })]);
      await f.tick();
      expect(retries(f).length).toBe(2);
      expect(retries(f)[1]).toBe(`${retryError("a", 1)} --early-end --wake ${EARLY_END_MESSAGE}`);
      f.home.dispose();
    });
    test("negative: absent next_retry_at does not bypass backoff", async () => {
      const f = fixture();
      f.set([early()]);
      await f.tick();
      expect(retries(f)).toEqual([]);
      f.home.dispose();
    });
    test("waits for next_retry_at, then recovers", async () => {
      const f = fixture();
      f.set([early({ next_retry_at: new Date(T0 + 15000).toISOString() })]);
      await f.tick();
      expect(retries(f)).toEqual([]);
      f.clock.ms = T0 + 16000;
      await f.tick();
      expect(retries(f).length).toBe(1);
      f.home.dispose();
    });
    for (const [name, extra] of [["hold", { hold: "x" }], ["needs-user", { needs_user: "q?" }], ["limit", { limit_reached: { limit: 1 } }]] as const) {
      test(`negative: ${name} blocks`, async () => {
        const f = fixture();
        f.set([early(extra)]);
        await f.tick();
        expect(retries(f)).toEqual([]);
        f.home.dispose();
      });
    }
    test("negative: paused run and other errors are untouched", async () => {
      const f = fixture();
      f.set([early()], { paused: true });
      await f.tick();
      f.set([early({ error: "boom" })]);
      await f.tick();
      expect(retries(f)).toEqual([]);
      f.home.dispose();
    });
  });

  test("a forced done without handoff is final: the watchdog does not resume it", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "running" }]);
    await f.tick();
    f.set([{ id: "a", status: "done", attempts: [], forced_done: "checked by hand" }]);
    await f.tick();
    expect(f.actions().filter((x) => x.startsWith("node retry"))).toEqual([]);
    f.home.dispose();
  });

  test("an unverified flag clears once handoff.md exists, without a new state change", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "running" }]);
    await f.tick();
    f.set([{ id: "a", status: "done", attempts: [], resumes: 2 }]);
    await f.tick();
    f.set([{ id: "a", status: "error", attempts: [], resumes: 2, error: "ended early without handoff" }]);
    expect(f.dog.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["a:unverified"]);
    f.home.write("runs/r1/out/a/handoff.md", "done\n");
    expect(f.dog.status().flags).toEqual([]);
    f.home.dispose();
  });

  test("coordinator hook: sweeps an unreachable coordinator, throttled, and skips a healthy one", async () => {
    const f = fixture();
    const sweeps = (): string[] => {
      const file = f.home.resolve("fake-dispatch.sweeps");
      return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l !== "") : [];
    };
    f.set([{ id: "a", status: "running" }], { coordinator: { pane_id: "p1", unreachable: null } });
    await f.tick();
    expect(sweeps()).toEqual([]);
    f.set([{ id: "a", status: "running" }], { coordinator: { pane_id: "p1", unreachable: { reason: "gone", at: "t" } } });
    await f.tick();
    expect(sweeps()).toEqual(["run messages r1 retry"]);
    await f.tick();
    expect(sweeps().length).toBe(1);
    f.clock.ms += 25_000;
    await f.tick();
    expect(sweeps().length).toBe(2);
    f.home.dispose();
  });

  test("coordinator hook: a reachable coordinator with a pending ask is swept", async () => {
    const f = fixture();
    f.home.write("runs/r1/inbox/orch/m1.json", JSON.stringify({ id: "m1", kind: "ask", delivered_at: null, status: "pending" }));
    f.set([{ id: "a", status: "running" }], { coordinator: { pane_id: "p1", unreachable: null } });
    await f.tick();
    expect(existsSync(f.home.resolve("fake-dispatch.sweeps"))).toBe(true);
    f.home.dispose();
  });

  test("coordinator hook: a tell held by the delivery gate is swept, a plain delivered tell is not", async () => {
    const f = fixture();
    const sweeps = (): number => (existsSync(f.home.resolve("fake-dispatch.sweeps")) ? readFileSync(f.home.resolve("fake-dispatch.sweeps"), "utf8").split("\n").filter((l) => l !== "").length : 0);
    f.home.write("runs/r1/inbox/orch/t0.json", JSON.stringify({ id: "t0", kind: "tell", from: "watchdog", status: "delivered", last_error: null }));
    f.home.write("runs/r1/inbox/orch/t1.json", JSON.stringify({ id: "t1", kind: "tell", from: "watchdog", status: "pending", last_error: "failed: pane gone" }));
    f.set([{ id: "a", status: "running" }], { coordinator: { pane_id: "p1", unreachable: null } });
    await f.tick();
    expect(sweeps()).toBe(0);
    f.home.write("runs/r1/inbox/orch/t2.json", JSON.stringify({ id: "t2", kind: "tell", from: "watchdog", status: "pending", last_error: "held: coordinator busy" }));
    f.clock.ms += 25_000;
    await f.tick();
    expect(sweeps()).toBe(1);
    f.home.dispose();
  });

  const goalCalls = (f: Fixture): string[] => f.log().filter((x) => x.rule === "goal").map((x) => x.action);
  const tells = (f: Fixture, kind: string): string[] => f.actions().filter((x) => x.startsWith("node tell") && x.includes(`${kind}:`));
  const advanceBy = async (f: Fixture, steps: number[]): Promise<void> => {
    for (const ms of steps) {
      f.clock.ms += ms;
      await f.tick();
    }
  };

  test("goal loop: ready nodes get run advance from the watchdog through 2/5/15/30 minute backoff, never a coordinator tell", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "waiting", prompt: "do a", updated: new Date(T0 - 121_000).toISOString() }]);
    await f.tick();
    expect(goalCalls(f)).toEqual(["run advance"]);
    await advanceBy(f, [119_000, 2_000, 299_000, 2_000, 899_000, 2_000]);
    expect(goalCalls(f).filter((x) => x === "run advance")).toHaveLength(3);
    await advanceBy(f, [1_800_000]);
    expect(goalCalls(f).filter((x) => x === "run advance")).toHaveLength(4);
    expect(tells(f, "ready-undispatched")).toEqual([]);
    const saved = JSON.parse(readFileSync(f.home.resolve("watchdog/r1/goal-loop.json"), "utf8"));
    expect(saved.stalls["ready-undispatched"].count).toBe(4);
    f.home.dispose();
  });

  const mutating = (f: Fixture): string[] => goalCalls(f).filter((x) => x === "run advance" || x === "run heal");

  test("manual auto_dispatch=false: ready-undispatched is told to the coordinator, never advanced", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "waiting", prompt: "do a", updated: new Date(T0 - 121_000).toISOString() }], { auto_dispatch: false });
    await f.tick();
    await advanceBy(f, [121_000]);
    expect(mutating(f)).toEqual([]);
    expect(tells(f, "ready-undispatched").length).toBeGreaterThan(0);
    f.home.dispose();
  });

  test("manual auto_dispatch=false: requirements-unowned is told, never healed or advanced", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R4", status: "partial", text: "need R4", nodes: ["gap-R4"] }] }));
    f.set([{ id: "gap-R4", status: "done" }, { id: "b", status: "blocked-user", needs_user: "pick one" }], { idle_autopilot: false, auto_dispatch: false });
    await f.tick();
    await advanceBy(f, [121_000, 121_000]);
    expect(mutating(f)).toEqual([]);
    expect(tells(f, "requirements-unowned").length).toBeGreaterThan(0);
    f.home.dispose();
  });

  test("manual mode: work no node represents is reported once", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R4", status: "partial", text: "need R4", nodes: [] }] }));
    f.set([], { idle_autopilot: false, auto_dispatch: false });
    await f.tick();
    await advanceBy(f, [121_000, 121_000, 3_600_000, 3_600_000]);
    expect(mutating(f)).toEqual([]);
    expect(tells(f, "zero-running-stall")).toHaveLength(1);
    f.home.dispose();
  });

  test("manual mode: only changed content repeats an unowned-requirement notice", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R4", status: "partial", text: "need R4", nodes: ["gap-R4"] }] }));
    f.set([{ id: "gap-R4", status: "done" }], { idle_autopilot: false, auto_dispatch: false });
    await f.tick();
    await advanceBy(f, Array.from({ length: 30 }, () => 60_000));
    expect(tells(f, "requirements-unowned")).toHaveLength(1);
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R4", status: "partial", text: "changed text", nodes: [] }] }));
    await advanceBy(f, [121_000, 3_600_000]);
    expect(tells(f, "requirements-unowned")).toHaveLength(2);
    expect(tells(f, "requirements-unowned")[1]).toContain("changed text");
    expect(tells(f, "zero-running-stall")).toHaveLength(1);
    f.home.dispose();
  });

  test("active pause: zero-running stall is told, never advanced; an expired pause advances again in the same tick", async () => {
    const f = fixture();
    f.set([{ id: "h", status: "waiting", hold: "wait for me" }], { automation_pause: { until: T0 + 10 * 60_000 } });
    await f.tick();
    await advanceBy(f, [121_000, 121_000]);
    expect(mutating(f)).toEqual([]);
    expect(goalCalls(f).filter((x) => x === "node tell").length).toBeGreaterThan(0);
    f.home.dispose();
  });

  test("manual auto_dispatch=false: zero-running stall is told, never advanced", async () => {
    const f = fixture();
    f.set([{ id: "h", status: "waiting", hold: "wait for me" }], { auto_dispatch: false });
    await f.tick();
    await advanceBy(f, [121_000, 121_000]);
    expect(mutating(f)).toEqual([]);
    expect(goalCalls(f).filter((x) => x === "node tell").length).toBeGreaterThan(0);
    f.home.dispose();
  });

  test("goal loop: nudge state survives a new watchdog service", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "waiting", prompt: "do a", updated: new Date(T0 - 121_000).toISOString() }]);
    await f.tick();
    const dog = new WatchdogService(f.home.path, { now: () => new Date(f.clock.ms), log: () => undefined, health: () => null, pidAlive: () => true });
    dog.engine.evaluate("r1");
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
    expect(goalCalls(f).filter((x) => x === "run advance")).toHaveLength(1);
    f.home.dispose();
  });

  // Stale delivery race: detection saw nodes without prompts, then the prompt landed on disk before the tell went out.
  const staleNeedsPrompt = async (disk: Node[], seen: Node[]): Promise<string[]> => {
    const f = fixture();
    f.set(disk);
    const state = JSON.parse(readFileSync(f.home.resolve("runs/r1/state.json"), "utf8"));
    (f.dog as unknown as { checkGoalStalls(r: string, s: unknown, n: Node[]): void }).checkGoalStalls("r1", state, seen);
    await Promise.all([...f.dog.inflight]);
    const out = tells(f, "ready-needs-prompt");
    f.home.dispose();
    return out;
  };

  test("goal loop: ready-needs-prompt is dropped when the prompt was stored before delivery", async () => {
    const seen: Node[] = [{ id: "fix-a1", status: "waiting" }];
    expect(await staleNeedsPrompt([{ id: "fix-a1", status: "running", prompt: "go" }], seen)).toEqual([]);
  });

  test("goal loop: ready-needs-prompt still fires for a node that really has no prompt", async () => {
    const seen: Node[] = [{ id: "fix-a1", status: "waiting" }];
    const out = await staleNeedsPrompt([{ id: "fix-a1", status: "waiting" }], seen);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("fix-a1");
  });

  test("goal loop: mixed stale and current keeps only the node still missing a prompt", async () => {
    const seen: Node[] = [{ id: "fix-a1", status: "waiting" }, { id: "b", status: "waiting" }];
    const out = await staleNeedsPrompt([{ id: "fix-a1", status: "running", prompt: "go" }, { id: "b", status: "waiting" }], seen);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("prompt, so the scheduler can never start them: b.");
    expect(out[0]).not.toContain("fix-a1");
  });

  test("goal loop: dotted ids are narrowed by id, not by regex", async () => {
    const seen: Node[] = [{ id: "fix.a1", status: "waiting" }, { id: "b.c", status: "waiting" }];
    const out = await staleNeedsPrompt([{ id: "fix.a1", status: "running", prompt: "go" }, { id: "b.c", status: "waiting" }], seen);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("start them: b.c. Store one:");
    expect(out[0]).not.toContain("fix.a1");
  });

  test("goal loop: an old goal-loop.json without the new fields still loads", async () => {
    const f = fixture();
    f.home.write("watchdog/r1/goal-loop.json", JSON.stringify({ stalls: { "run-finishable": { signature: "finish", since: T0 - 600_000, lastNudged: T0 - 600_000, count: 1 } } }));
    f.set([{ id: "a", status: "done" }]);
    await f.tick();
    expect(tells(f, "run-finishable")).toHaveLength(1);
    const saved = JSON.parse(readFileSync(f.home.resolve("watchdog/r1/goal-loop.json"), "utf8"));
    expect(saved.stalls["run-finishable"].count).toBe(2);
    f.home.dispose();
  });

  test("goal loop: detects idle running nodes, unowned requirements, missing watch and unanswered asks", async () => {
    const f = fixture({ watch: false });
    f.home.write("profiles.json", JSON.stringify({ settings: { stall_minutes: 1 } }));
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R1", status: "open", text: "missing work", nodes: [] }] }));
    f.home.write("runs/r1/inbox/orch/q1.json", JSON.stringify({ id: "q1", kind: "ask", from: "g1", text: "approve?", created_at: new Date(T0 - 121_000).toISOString(), answer: null }));
    const running = [{ id: "a", status: "running", started_at: new Date(T0 - 180_000).toISOString(), updated: new Date(T0 - 180_000).toISOString() }];
    // A coordinator with no session, pane or terminal route: only then is a missing watch told.
    f.set(running, { coordinator: { unreachable: null } });
    await f.tick();
    await advanceBy(f, [121_000]);
    expect(tells(f, "running-idle")).toHaveLength(1);
    expect(tells(f, "watch-missing")).toHaveLength(1);
    expect(tells(f, "ask-unanswered")).toHaveLength(1);
    expect(tells(f, "requirements-unowned")).toEqual([]);
    expect(goalCalls(f).filter((x) => x.startsWith("run "))).toEqual(["run heal", "run advance"]);
    f.home.dispose();
  });

  test("idle autopilot: run-idle-with-open-work runs `run autopilot` once on the 2nd tick, and replaces requirements-waiting", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R4", status: "in_progress", text: "need R4", nodes: ["a"] }] }));
    f.set([{ id: "a", status: "done" }], { goal_file: "/goal.md" });
    const autopilot = (): string[] => goalCalls(f).filter((x) => x.startsWith("run autopilot"));
    await f.tick();
    expect(autopilot()).toEqual([]);
    await advanceBy(f, [30_000]);
    expect(autopilot()).toHaveLength(1);
    await advanceBy(f, [30_000, 121_000, 121_000]);
    expect(autopilot()).toHaveLength(1);
    // 15 min boundary: just under waits, exactly at fires.
    await advanceBy(f, [627_000]);
    expect(autopilot()).toHaveLength(1);
    await advanceBy(f, [1_000]);
    expect(autopilot()).toHaveLength(2);
    await advanceBy(f, [900_000]);
    expect(autopilot()).toHaveLength(3);
    // F31: past the pass limit the recheck continues at the same 15 min cadence, not silence.
    await advanceBy(f, [900_000]);
    expect(autopilot()).toHaveLength(4);
    await advanceBy(f, [60_000]);
    expect(autopilot()).toHaveLength(4);
    expect(tells(f, "requirements-waiting")).toEqual([]);
    f.home.dispose();
  });

  test("idle autopilot: six held or blocked waiting nodes with open work still run `run autopilot` once and tell one blocker wake", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R9", status: "in_progress", text: "need R9", nodes: ["a"] }] }));
    const nodes = [
      { id: "a", status: "done" },
      { id: "h1", status: "waiting", hold: "quota" }, { id: "h2", status: "waiting", hold: "quota" }, { id: "h3", status: "waiting", needs_user: "pick" },
      { id: "b1", status: "waiting" }, { id: "b2", status: "waiting" }, { id: "b3", status: "waiting" },
    ];
    f.set(nodes, { goal_file: "/goal.md", edges: [["h1", "b1"], ["h2", "b2"], ["h3", "b3"]] });
    const autopilot = (): string[] => goalCalls(f).filter((x) => x.startsWith("run autopilot"));
    await f.tick();
    await advanceBy(f, [30_000]);
    expect(autopilot()).toHaveLength(1);
    await advanceBy(f, [121_000]);
    const wake = tells(f, "idle-held-blockers");
    expect(wake).toHaveLength(1);
    expect(wake[0]).toContain("h1 (held");
    expect(wake[0]).toContain("b1 (blocked on h1)");
    expect(wake[0]).toContain("dispatch.ts run status r1");
    await advanceBy(f, [900_000, 3_600_000]);
    expect(tells(f, "idle-held-blockers")).toHaveLength(1);
    expect(f.starts()).toEqual([]);
    // A changed blocker set rearms the wake.
    f.set(nodes.filter((n) => n.id !== "h2" && n.id !== "b2"), { goal_file: "/goal.md", edges: [["h1", "b1"], ["h3", "b3"]] });
    await f.tick();
    await advanceBy(f, [121_000]);
    expect(tells(f, "idle-held-blockers")).toHaveLength(2);
    f.home.dispose();
  });

  test("idle autopilot: a ready waiting node stops the idle pass (no double dispatch); kill switch stays off; a running node stops it", async () => {
    for (const [patch, extra, want] of [
      [{ goal_file: "/goal.md" }, { id: "r", status: "waiting", prompt: "go" }, 0],
      [{ goal_file: "/goal.md" }, { id: "r", status: "running" }, 0],
      [{ goal_file: "/goal.md", idle_autopilot: false }, { id: "h0", status: "waiting", hold: "x" }, 0],
    ] as const) {
      const f = fixture();
      f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R9", status: "in_progress", text: "x", nodes: ["a"] }] }));
      f.set([{ id: "a", status: "done" }, { id: "h1", status: "waiting", hold: "quota" }, extra as never], patch);
      await advanceBy(f, [0, 30_000, 30_000, 121_000]);
      expect(goalCalls(f).filter((x) => x.startsWith("run autopilot"))).toHaveLength(want);
      expect(tells(f, "idle-held-blockers")).toEqual([]);
      f.home.dispose();
    }
  });

  test("idle autopilot: a partial requirement with no goal file and no active node triggers `run autopilot` within 2 ticks", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R36", status: "partial", text: "x", nodes: ["a"] }, { id: "R37", status: "in_progress", text: "y", nodes: ["a"] }] }));
    f.set([{ id: "a", status: "done" }]);
    await f.tick();
    await advanceBy(f, [30_000]);
    expect(goalCalls(f).filter((x) => x.startsWith("run autopilot"))).toHaveLength(1);
    f.home.dispose();
  });

  test("idle autopilot: off without a goal file or with idle_autopilot false", async () => {
    for (const patch of [{}, { goal_file: "/goal.md", idle_autopilot: false }]) {
      const f = fixture();
      f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R4", status: "open", text: "x", nodes: [] }] }));
      f.set([{ id: "a", status: "done" }], patch);
      await advanceBy(f, [0, 30_000, 30_000]);
      expect(goalCalls(f).filter((x) => x.startsWith("run autopilot"))).toEqual([]);
      f.home.dispose();
    }
  });

  test("goal loop: unowned requirements are healed once per signature, then told once as requirements-waiting, then silent", async () => {
    const f = fixture();
    const reqs = (ids: string[]): void => f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: ids.map((id) => ({ id, status: "partial", text: `need ${id}`, nodes: [`gap-${id}`] })) }));
    reqs(["R4"]);
    // b is active but neither ready nor running, so no other stall kind fires.
    // idle_autopilot false: a partial requirement now turns the autopilot on by default, and it owns open requirements.
    f.set([{ id: "gap-R4", status: "done" }, { id: "b", status: "blocked-user", needs_user: "pick one" }], { idle_autopilot: false });
    await f.tick();
    expect(goalCalls(f)).toEqual([]);
    await advanceBy(f, [121_000]);
    expect(goalCalls(f)).toEqual(["run heal", "run advance"]);
    expect(tells(f, "requirements-waiting")).toEqual([]);
    await advanceBy(f, [60_000]);
    expect(tells(f, "requirements-waiting")).toEqual([]);
    await advanceBy(f, [61_000]);
    const waiting = tells(f, "requirements-waiting");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toContain("R4 (need R4)");
    expect(waiting[0]).toContain("no heal is needed");
    await advanceBy(f, [300_000, 900_000, 1_800_000, 3_600_000]);
    expect(goalCalls(f).filter((x) => x === "run heal")).toHaveLength(1);
    expect(tells(f, "requirements-waiting")).toHaveLength(1);
    // A new signature restarts the cycle: heal once more, then one more waiting message.
    reqs(["R4", "R5"]);
    await f.tick();
    await advanceBy(f, [121_000]);
    expect(goalCalls(f).filter((x) => x === "run heal")).toHaveLength(2);
    await advanceBy(f, [121_000, 3_600_000]);
    expect(tells(f, "requirements-waiting")).toHaveLength(2);
    f.home.dispose();
  });

  test("goal loop: a goal-loop.json from before the heal rule (count 1, no heal) still heals once", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R4", status: "partial", text: "need R4", nodes: ["gap-R4"] }] }));
    f.home.write("watchdog/r1/goal-loop.json", JSON.stringify({ stalls: { "requirements-unowned": { signature: "R4", since: f.clock.ms - 3_600_000, lastNudged: f.clock.ms - 1_800_000, count: 1 } } }));
    f.set([{ id: "gap-R4", status: "done" }, { id: "b", status: "blocked-user", needs_user: "pick one" }]);
    await f.tick();
    await advanceBy(f, [1_000]);
    expect(goalCalls(f).filter((x) => x === "run heal")).toHaveLength(1);
    f.home.dispose();
  });

  test("goal loop: a coordinator tell stops after 2 nudges with the same signature; a new signature re-arms it", async () => {
    const f = fixture();
    const ask = (id: string): void => f.home.write(`runs/r1/inbox/orch/${id}.json`, JSON.stringify({ id, kind: "ask", from: "g1", text: "approve?", created_at: new Date(T0 - 121_000).toISOString(), answer: null }));
    ask("q1");
    f.set([{ id: "a", status: "done" }]);
    await f.tick();
    expect(tells(f, "ask-unanswered")).toHaveLength(1);
    await advanceBy(f, [300_000]);
    expect(tells(f, "ask-unanswered")).toHaveLength(2);
    await advanceBy(f, [900_000, 1_800_000, 1_800_000, 3_600_000]);
    expect(tells(f, "ask-unanswered")).toHaveLength(2);
    ask("q2");
    await f.tick();
    expect(tells(f, "ask-unanswered")).toHaveLength(3);
    f.home.dispose();
  });

  test("goal loop: an ack for the current signature silences a kind; a malformed ack file means no acks", async () => {
    const f = fixture();
    f.home.write("watchdog/r1/goal-ack.json", "{not json");
    f.set([{ id: "a", status: "done" }]);
    await f.tick();
    await advanceBy(f, [121_000]);
    expect(tells(f, "run-finishable")).toHaveLength(1);
    f.home.write("watchdog/r1/goal-ack.json", JSON.stringify({ "run-finishable": { signature: "finish", at: new Date(f.clock.ms).toISOString() } }));
    await advanceBy(f, [300_000, 900_000]);
    expect(tells(f, "run-finishable")).toHaveLength(1);
    f.home.dispose();
  });

  test("goal loop: an ack for another signature does not silence the kind", async () => {
    const f = fixture();
    f.home.write("watchdog/r1/goal-ack.json", JSON.stringify({ "ask-unanswered": { signature: "q0", at: new Date(T0).toISOString() } }));
    f.home.write("runs/r1/inbox/orch/q1.json", JSON.stringify({ id: "q1", kind: "ask", from: "g1", text: "approve?", created_at: new Date(T0 - 121_000).toISOString(), answer: null }));
    f.set([{ id: "a", status: "done" }]);
    await f.tick();
    expect(tells(f, "ask-unanswered")).toHaveLength(1);
    f.home.dispose();
  });

  test("goal loop: watch-missing stays silent while the coordinator has a ses_ session, a pane or a terminal", async () => {
    const f = fixture({ watch: false });
    const nodes = [{ id: "b", status: "blocked-user", needs_user: "pick one" }];
    for (const coordinator of [{ session_id: "ses_abc", unreachable: null }, { pane_id: "p1", unreachable: null }, { terminal: { kind: "herdr" }, unreachable: null }]) {
      f.set(nodes, { coordinator });
      await advanceBy(f, [0, 121_000]);
    }
    expect(tells(f, "watch-missing")).toEqual([]);
    f.set(nodes, { coordinator: { session_id: "opaque-id", unreachable: null } });
    await advanceBy(f, [0, 121_000]);
    expect(tells(f, "watch-missing")).toHaveLength(1);
    f.home.dispose();
  });

  test("goal loop: a run with no active node and all requirements closed gets one run-finishable nudge, no watch-missing", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "done" }, { id: "b", status: "stopped" }]);
    await f.tick();
    f.clock.ms += 121_000;
    await f.tick();
    const messages = f.actions().filter((x) => x.startsWith("node tell"));
    expect(messages.filter((x) => x.includes("run-finishable") && x.includes("run finish") && x.includes("--cover-stopped"))).toHaveLength(1);
    expect(messages.filter((x) => x.includes("watch-missing"))).toHaveLength(0);
    f.home.dispose();
  });

  test("goal loop: muted, finished and resolved runs stop nudges", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "waiting", prompt: "do a", updated: new Date(T0 - 121_000).toISOString() }], { muted: true });
    await f.tick();
    f.set([{ id: "a", status: "waiting", prompt: "do a", updated: new Date(T0 - 121_000).toISOString() }], { muted: false });
    await f.tick();
    f.set([{ id: "a", status: "done" }]);
    await f.tick();
    f.clock.ms += 1_800_000;
    f.set([{ id: "a", status: "done" }], { status: "done" });
    await f.tick();
    expect(goalCalls(f).filter((x) => x === "run advance")).toHaveLength(1);
    f.home.dispose();
  });

  test("rule 1: runs the auto-dispatch engine for ready nodes", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "waiting", profile: "p" }], { auto_dispatch: true });
    await f.tick();
    expect(f.starts()).toEqual(["r1 a p"]);
    f.home.dispose();
  });

  test("rule 2a: a node dead for 2 minutes is marked lost and retried once, then flagged", async () => {
    const f = fixture({ alive: false });
    f.home.write("jobs/j1/pid", "999999\n");
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [] }]);
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    f.clock.ms += 60_000;
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    f.clock.ms += 61_000;
    await f.tick();
    expect(f.ruleActions()).toEqual(["node update r1 a error --error process died --expected-state 0.0:running:0:j1", retryLost]);
    // The retried attempt dies too: no second retry, a flag instead.
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [{}] }]);
    await f.tick();
    f.clock.ms += 121_000;
    await f.tick();
    expect(f.ruleActions()).toEqual(["node update r1 a error --error process died --expected-state 0.0:running:0:j1", retryLost, "node update r1 a error --error process died --expected-state 0.0:running:1:j1"]);
    // The real update leaves the node in error; the flag belongs to that status.
    f.set([{ id: "a", status: "error", error: "process died", job_id: "j1", owner_kind: "job", attempts: [{}, {}] }]);
    expect(f.dog.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["a:lost"]);
    expect(f.dog.status().runs["r1"]?.retried).toBe(1);
    f.home.dispose();
  });

  test("rule 2a: a live process or a recorded exit is never lost", async () => {
    const f = fixture({ alive: true });
    f.home.write("jobs/j1/pid", "1\n");
    f.home.write("jobs/j2/pid", "999999\n");
    f.home.write("jobs/j2/exit_code", "0\n");
    f.set([{ id: "a", status: "running", job_id: "j1" }, { id: "b", status: "running", job_id: "j2" }]);
    await f.tick();
    f.clock.ms += 300_000;
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    f.home.dispose();
  });

  test("rule 2: a live job pid is never lost or stalled, whatever health says", async () => {
    const f = fixture({ alive: true, health: health([{ id: "a", health: "dead" }, { id: "b", health: "stalled", idle_min: 40 }]) });
    f.home.write("jobs/j1/pid", "123\n");
    f.home.write("jobs/j2/pid", "124\n");
    f.set([
      { id: "a", status: "running", job_id: "j1", owner_kind: "session", owner_id: "ses_a" },
      { id: "b", status: "running", job_id: "j2", owner_kind: "job" },
    ]);
    await f.tick();
    f.clock.ms += 600_000;
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    expect(f.log().filter((x) => x.rule !== "goal")).toEqual([]);
    expect(f.dog.status().flags).toEqual([]);
    f.home.dispose();
  });

  test("rule 2: a growing job log is never lost or stalled; a quiet one is, after 2 minutes", async () => {
    const f = fixture({ alive: false, health: health([{ id: "a", health: "stalled", idle_min: 30 }]) });
    f.home.write("jobs/j1/pid", "999999\n");
    const old = new Date(T0 - 3_600_000);
    const writeLog = (text: string, at: Date = old): void => {
      f.home.write("jobs/j1/log", text);
      utimesSync(f.home.resolve("jobs/j1/log"), at, at);
    };
    writeLog("a\n", new Date(T0));
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [] }]);
    await f.tick();
    for (let i = 0; i < 4; i += 1) {
      f.clock.ms += 61_000;
      writeLog("a\n".repeat(i + 2));
      await f.tick();
    }
    expect(f.ruleActions()).toEqual([]);
    expect(f.log().filter((x) => x.rule !== "goal")).toEqual([]);
    // The log stops growing: the dead pid counts from here, and the stall verdict now holds.
    f.clock.ms += 61_000;
    await f.tick();
    f.clock.ms += 121_000;
    await f.tick();
    expect(f.ruleActions()).toEqual(["node update r1 a error --error process died --expected-state 0.0:running:0:j1", retryLost]);
    f.home.dispose();
  });

  test("rule 2b: a job log written within stall_minutes keeps the node out of stalled", async () => {
    const f = fixture({ alive: false, health: health([{ id: "a", health: "stalled", idle_min: 20 }]) });
    f.home.write("jobs/j1/pid", "999999\n");
    f.home.write("jobs/j1/log", "x\n");
    const fresh = new Date(T0 - 60_000);
    utimesSync(f.home.resolve("jobs/j1/log"), fresh, fresh);
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "session", owner_id: "ses_1" }]);
    await f.tick();
    expect(f.log().filter((a) => a.rule === "stalled")).toEqual([]);
    f.home.dispose();
  });

  test("rule 2b: without a verdict a quiet node is stalled after stall_minutes", async () => {
    const f = fixture({ alive: false });
    f.set([{ id: "a", status: "running", owner_kind: "session", owner_id: "ses_1", updated: new Date(T0 - 16 * 60_000).toISOString() }]);
    await f.tick();
    expect(f.log().map((a) => `${a.rule}:${a.action}:${a.detail}`)).toEqual(["stalled:flag:idle 16 min"]);
    f.home.dispose();
  });

  test("rule 2b: a stalled node is flagged once and not touched", async () => {
    const f = fixture({ health: health([{ id: "a", health: "stalled", idle_min: 22 }]) });
    f.set([{ id: "a", status: "running", owner_kind: "session", owner_id: "ses_1" }]);
    await f.tick();
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    const flags = f.log().filter((a) => a.rule === "stalled");
    expect(flags).toHaveLength(1);
    expect(flags[0]?.action).toBe("flag");
    expect(flags[0]?.detail).toBe("idle 22 min");
    expect(f.dog.status().flags.map((x) => x.rule)).toEqual(["stalled"]);
    f.home.dispose();
  });

  test("stuck-after-result: a node run sync marked is flagged once, and the flag clears with the mark", async () => {
    const f = fixture();
    const mark = { job: "j1", since: new Date(T0 - 9 * 60_000).toISOString(), idle_min: 9 };
    f.set([{ id: "a", status: "running", owner_kind: "session", owner_id: "ses_1", updated: new Date(T0).toISOString(), stuck_after_result: mark }]);
    await f.tick();
    await f.tick();
    const flags = f.log().filter((a) => a.rule === "stuck-after-result");
    expect(flags).toHaveLength(1);
    expect(flags[0]?.detail).toBe("result recorded, job j1 alive, log idle 9 min: dispatch.ts node reap r1 a");
    expect(f.dog.status().flags.map((x) => x.rule)).toContain("stuck-after-result");
    f.set([{ id: "a", status: "running", owner_kind: "session", owner_id: "ses_1", updated: new Date(T0).toISOString(), stuck_after_result: null }]);
    await f.tick();
    expect(f.dog.status().flags.map((x) => x.rule)).not.toContain("stuck-after-result");
    expect(f.ruleActions()).toEqual([]);
    f.home.dispose();
  });

  test("rule 3: done without handoff.md resumes the same session twice, then errors and flags; a handoff means nothing happens", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "running" }, { id: "b", status: "running" }]);
    await f.tick();
    f.home.write("runs/r1/out/b/handoff.md", "# done\n");
    f.set([{ id: "a", status: "done", attempts: [] }, { id: "b", status: "done" }]);
    await f.tick();
    expect(f.actions()).toEqual([retryDone("a", 0)]);
    expect(f.log().at(-1)?.detail).toMatch(/resume 1 of 2 \(same session\)/);
    // The resumed attempt ends early again: one more resume (the node now counts 1).
    f.set([{ id: "a", status: "running", attempts: [{}], resumes: 1 }, { id: "b", status: "done" }]);
    await f.tick();
    f.set([{ id: "a", status: "done", attempts: [{}], resumes: 1 }, { id: "b", status: "done" }]);
    await f.tick();
    expect(f.actions()).toHaveLength(2);
    expect(f.actions()[1]).toBe(retryDone("a", 1));
    expect(f.log().at(-1)?.detail).toMatch(/resume 2 of 2/);
    // The third early end: no resume left, the node is marked error and flagged.
    f.set([{ id: "a", status: "running", attempts: [{}, {}], resumes: 2 }, { id: "b", status: "done" }]);
    await f.tick();
    f.set([{ id: "a", status: "done", attempts: [{}, {}], resumes: 2 }, { id: "b", status: "done" }]);
    await f.tick();
    expect(f.actions()).toHaveLength(3);
    expect(f.actions()[2]).toBe("node update r1 a error --force --error ended early without handoff --expected-state 0.0:done:2:");
    f.set([{ id: "a", status: "error", attempts: [{}, {}], resumes: 2, error: "ended early without handoff" }, { id: "b", status: "done" }]);
    expect(f.dog.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["a:unverified"]);
    // The handoff shows up later: the stale flag clears on the next sweep, with no status change.
    f.home.write("runs/r1/out/a/handoff.md", "# late handoff\n");
    await f.tick();
    expect(f.dog.status().flags).toEqual([]);
    f.home.dispose();
  });

  test("a loop tick node is exempt: done without handoff, error, dead job and stalls cause no action", async () => {
    const run = "loop-20261116-100000-ab12";
    const f = fixture({ run, alive: false });
    f.home.write(`loops/${run}/state.json`, JSON.stringify({ id: run, status: "running" }));
    f.set([{ id: "i1", label: "Tick 1", status: "running", origin: "loop" }, { id: "i2", label: "Tick 2", status: "running" }]);
    await f.tick();
    f.set([{ id: "i1", status: "done", origin: "loop", attempts: [] }, { id: "i2", status: "error", error: "exit=unknown", attempts: [] }]);
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    expect(f.dog.status().flags).toEqual([]);
    f.home.dispose();
  });

  test("a stopped loop: nothing in its run is retried, whatever the node looks like", async () => {
    const run = "loop-20261116-100500-cd34";
    const f = fixture({ run, alive: false });
    f.home.write(`loops/${run}/state.json`, JSON.stringify({ id: run, status: "stopped", reason: "stopped" }));
    f.set([{ id: "work", status: "running", job_id: "job-gone" }]);
    await f.tick();
    f.clock.ms += 300_000;
    await f.tick();
    f.set([{ id: "work", status: "error", error: "process died", attempts: [] }]);
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    f.home.dispose();
  });

  test("a node of a normal run carrying loop_id is exempt too, and the same node without it is verified", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "running", loop_id: "loop-x" }, { id: "b", status: "running" }]);
    await f.tick();
    f.set([{ id: "a", status: "done", loop_id: "loop-x", attempts: [] }, { id: "b", status: "done", attempts: [] }]);
    await f.tick();
    expect(f.actions()).toEqual([retryDone("b", 0)]);
    f.home.dispose();
  });

  test("rule 4: an infra error is retried once; a test failure never", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "running" }, { id: "b", status: "running" }]);
    await f.tick();
    f.set([{ id: "a", status: "error", error: "exit=unknown", attempts: [] }, { id: "b", status: "error", error: "3 tests failed" }]);
    await f.tick();
    expect(f.actions()).toEqual([retryError("a")]);
    f.set([{ id: "a", status: "running", attempts: [{}] }, { id: "b", status: "error", error: "3 tests failed" }]);
    await f.tick();
    f.set([{ id: "a", status: "error", error: "dispatch exit 1", attempts: [{}] }, { id: "b", status: "error", error: "3 tests failed" }]);
    await f.tick();
    expect(f.actions()).toEqual([retryError("a")]);
    expect(f.dog.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["a:infra-retry"]);
    f.home.dispose();
  });

  test("top rule: an unknown job process becomes one infra retry, not a test retry", async () => {
    const f = fixture({ alive: false });
    f.home.write("jobs/j1/pid", "999999\n");
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [] }]);
    await f.tick();
    f.clock.ms += 121_000;
    await f.tick();
    expect(f.ruleActions()).toEqual(["node update r1 a error --error process died --expected-state 0.0:running:0:j1", retryLost]);

    f.set([{ id: "b", status: "error", error: "2 tests failed", attempts: [] }]);
    await f.tick();
    expect(f.ruleActions()).toEqual(["node update r1 a error --error process died --expected-state 0.0:running:0:j1", retryLost]);
    f.home.dispose();
  });

  test("rule 4b: a CLI/source error is told to the coordinator, flagged cli-source, never retried", async () => {
    const f = fixture();
    const error = "ReferenceError: foo is not defined at skills/orch/core/usage.ts:12";
    f.set([{ id: "a", status: "running" }]);
    await f.tick();
    f.set([{ id: "a", status: "error", error, attempts: [] }]);
    await f.tick();
    await f.tick();
    expect(f.actions()).toHaveLength(1);
    expect(f.actions()[0]).toStartWith("node tell r1 coordinator Node a failed with a CLI or source error.");
    expect(f.actions()[0]).toEndWith(`${error} --from watchdog`);
    expect(f.actions().some((x) => x.startsWith("node retry"))).toBe(false);
    expect(f.log().map((x) => `${x.rule}:${x.action}`)).toEqual(["cli-source:flag", "cli-source:node tell"]);
    expect(f.dog.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["a:cli-source"]);
    expect(f.dog.status().runs["r1"]).toMatchObject({ cli_source: 1, flagged: 1, retried: 0 });
    // The node leaves error: the flag clears.
    f.set([{ id: "a", status: "running", attempts: [{}] }]);
    expect(f.dog.status().flags).toEqual([]);
    f.home.dispose();
  });

  test("rule 4b: CLI/source error classification", () => {
    expect(isCliSourceError("ReferenceError: x is not defined")).toBe(true);
    expect(isCliSourceError("TypeError: cannot read properties of undefined")).toBe(true);
    expect(isCliSourceError("SyntaxError: Unexpected token")).toBe(true);
    expect(isCliSourceError("error: Cannot find module './gone'")).toBe(true);
    expect(isCliSourceError("bar is not defined")).toBe(true);
    expect(isCliSourceError("at cmdRun (skills/orch/core/usage.ts:40:3)")).toBe(true);
    expect(isCliSourceError("crash in skills/orch/scripts/dispatch.ts")).toBe(true);
    expect(isCliSourceError("dispatch exit 1")).toBe(false);
    expect(isCliSourceError("3 tests failed")).toBe(false);
    expect(isCliSourceError(null)).toBe(false);
    expect(isCliSourceError("")).toBe(false);
  });

  test("rule 9b: a node starting for over 3 minutes whose job is alive is stamped started, never marked stuck", async () => {
    const f = fixture({ alive: true });
    f.home.write("jobs/j1/pid", "1\n");
    f.set([{
      id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [],
      dispatched_at: new Date(f.clock.ms).toISOString(), started_at: null, seg_open: true,
    }]);
    f.clock.ms += 400_000;
    await f.tick();
    expect(f.actions()).toEqual(["node started r1 a --expected-state 0.0:running:0:j1"]);
    f.home.dispose();
  });

  test("rule 9: a node starting for over 3 minutes is marked stuck and retried once, then flagged", async () => {
    const f = fixture({ alive: false });
    const starting = (attempts: unknown[]): Node => ({
      id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts,
      dispatched_at: new Date(f.clock.ms).toISOString(), started_at: null, seg_open: true,
    });
    f.home.write("jobs/j1/pid", "1\n");
    f.set([starting([])]);
    f.clock.ms += 179_000;
    await f.tick();
    expect(f.ruleActions()).toEqual([]);
    f.clock.ms += 2_000;
    await f.tick();
    expect(f.actions()).toEqual(["node update r1 a error --error stuck starting --expected-state 0.0:running:0:j1", retryLost]);
    expect(isInfraError("stuck starting")).toBe(true);
    // Running for real (started_at set): never treated as starting.
    f.set([{ ...starting([{}]), started_at: new Date(f.clock.ms).toISOString() }]);
    f.clock.ms += 600_000;
    await f.tick();
    expect(f.actions()).toHaveLength(2);
    // The retried attempt is stuck too: no second retry, a flag instead.
    f.set([starting([{}])]);
    f.clock.ms += 181_000;
    await f.tick();
    expect(f.actions()).toEqual(["node update r1 a error --error stuck starting --expected-state 0.0:running:0:j1", retryLost, "node update r1 a error --error stuck starting --expected-state 0.0:running:1:j1"]);
    // The real update leaves the node in error; the flag belongs to that status.
    f.set([{ id: "a", status: "error", error: "stuck starting", attempts: [{}, {}] }]);
    expect(f.dog.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["a:starting"]);
    f.home.dispose();
  });

  test("rule 4: infra error classification", () => {
    expect(isInfraError("exit=unknown")).toBe(true);
    expect(isInfraError("dispatch exit 2")).toBe(true);
    expect(isInfraError("model unavailable: claude-x")).toBe(true);
    expect(isInfraError("process died")).toBe(true);
    expect(isInfraError("exit=1")).toBe(false);
    expect(isInfraError("tests failed after process died")).toBe(false);
    expect(isInfraError(null)).toBe(false);
  });

  test("rule 5: an auto_dispatch run with every node done is finished once", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "done" }, { id: "b", status: "done" }], { auto_dispatch: true });
    await f.tick();
    await f.tick();
    expect(f.actions()).toEqual(["run gate r1"]);
    expect(f.dog.status().runs["r1"]?.finished).toBe(1);
    f.home.dispose();
  });

  test("rule 5: a run without auto_dispatch is not finished; its orchestrator is told to verify and finish", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "done" }]);
    await f.tick();
    expect(f.actions()).toEqual(["node tell r1 coordinator all nodes settled: run verify and finish --from watchdog"]);
    f.home.dispose();
  });

  test("restart: a new service on the same home re-attaches to the running run, keeps its jobs, restores monitors and repeats no retry", async () => {
    const f = fixture({ alive: true });
    f.home.write("jobs/j1/pid", "4242\n");
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [] }, { id: "b", status: "running", attempts: [] }]);
    await f.tick();
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [] }, { id: "b", status: "error", error: "exit=unknown", attempts: [] }]);
    await f.tick();
    expect(f.ruleActions()).toEqual([retryError("b")]);
    f.dog.stop();

    // The dashboard restarts: a fresh service, the same home, the job still alive.
    const monitors: string[][] = [];
    expect(await ensureMonitors(async (args) => (monitors.push([...args]), { code: 0, stdout: "", stderr: "" }), () => undefined)).toBe(true);
    expect(monitors).toEqual([["run", "health", "--ensure-monitors"]]);
    const dog2 = new WatchdogService(f.home.path, { now: () => new Date(f.clock.ms), log: () => undefined, health: () => null, pidAlive: (pid) => pid === 4242, watchAlive: () => true });
    const tick2 = async (): Promise<void> => {
      dog2.engine.evaluate("r1");
      await Promise.all([...dog2.inflight, ...dog2.engine.inflight]);
    };
    await tick2();
    // The retry did not land yet: b is still error. The claim from before the restart stops a second retry.
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [] }, { id: "b", status: "running", attempts: [{}] }]);
    await tick2();
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job", attempts: [] }, { id: "b", status: "error", error: "exit=unknown", attempts: [{}] }]);
    await tick2();
    f.clock.ms += 300_000;
    await tick2();
    expect(f.ruleActions()).toEqual([retryError("b")]);
    // The running job is never marked lost or stopped, and the counters carry over.
    expect(f.log().some((x) => x.node === "a")).toBe(false);
    expect(dog2.status().runs["r1"]?.retried).toBe(1);
    expect(dog2.status().flags.map((x) => `${x.node}:${x.rule}`)).toEqual(["b:infra-retry"]);
    dog2.stop();
    f.home.dispose();
  });

  test("rule 6: every action is one JSON line in actions.log, and counters survive a restart", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "done" }], { auto_dispatch: true });
    await f.tick();
    const lines = f.log();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ run: "r1", node: null, rule: "finish", action: "run gate", rc: 0 });
    const again = new WatchdogService(f.home.path, { log: () => undefined });
    const status = again.status();
    expect(status.state).toBe("off");
    expect(status.runs["r1"]?.finished).toBe(1);
    expect(status.last_actions[0]?.rule).toBe("finish");
    f.home.dispose();
  });

  test("owner binding is owned by the reconciler, not every watchdog sweep", async () => {
    const f = fixture();
    const owners = (): string[] => (existsSync(f.home.resolve("fake-dispatch.owners")) ? readFileSync(f.home.resolve("fake-dispatch.owners"), "utf8").split("\n").filter((l) => l !== "") : []);
    f.set([{ id: "a", status: "running" }]);
    await f.tick();
    await f.tick();
    expect(owners()).toEqual([]);
    f.clock.ms += 30_000;
    await f.tick();
    expect(owners()).toEqual([]);
    expect(f.ruleActions()).toEqual([]);
    expect(f.log().filter((x) => x.rule !== "goal")).toEqual([]);
    f.home.dispose();
  });

  test("old finished nodes are backfilled by the reconciler, not watchdog sweeps", async () => {
    const f = fixture();
    const owners = (): string[] => (existsSync(f.home.resolve("fake-dispatch.owners")) ? readFileSync(f.home.resolve("fake-dispatch.owners"), "utf8").split("\n").filter((l) => l !== "") : []);
    f.set([{ id: "a", status: "done", updated: "2026-11-16T08:00:00Z" }, { id: "b", status: "pending" }]);
    await f.tick();
    f.clock.ms += 60_000;
    await f.tick();
    expect(owners()).toEqual([]);
    f.set([{ id: "a", status: "done", updated: new Date(f.clock.ms).toISOString() }, { id: "b", status: "pending" }]);
    f.clock.ms += 60_000;
    await f.tick();
    expect(owners()).toEqual([]);
    f.home.dispose();
  });

  test("rule 8: a job-bound session node is judged by its job: a dead job pid is lost", async () => {
    const f = fixture({ alive: false });
    f.home.write("jobs/j1/pid", "999999\n");
    f.home.write("jobs/j1/log", "x\n");
    utimesSync(f.home.resolve("jobs/j1/log"), new Date(T0 - 600_000), new Date(T0 - 600_000));
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "session", owner_id: "ses_x", owner_bind: "job" }]);
    await f.tick();
    f.clock.ms += 130_000;
    await f.tick();
    expect(f.ruleActions()).toEqual(["node update r1 a error --error process died --expected-state 0.0:running:0:j1", retryLost]);
    f.home.dispose();
  });

  test("rule 7: paused, stopped and covered runs are never acted on", async () => {
    for (const patch of [{ paused: true }, { stopped: true }, { status: "covered", covered_by: "r2" }]) {
      const f = fixture({ alive: false, health: health([{ id: "a", health: "stalled", idle_min: 99 }]) });
      f.home.write("jobs/j1/pid", "999999\n");
      f.set([{ id: "a", status: "running", job_id: "j1" }, { id: "b", status: "running" }], { auto_dispatch: true, ...patch });
      await f.tick();
      f.set([{ id: "a", status: "running", job_id: "j1" }, { id: "b", status: "error", error: "exit=unknown" }], { auto_dispatch: true, ...patch });
      f.clock.ms += 300_000;
      await f.tick();
      f.set([{ id: "a", status: "done" }, { id: "b", status: "done" }], { auto_dispatch: true, ...patch });
      await f.tick();
      expect(f.ruleActions()).toEqual([]);
      expect(f.log().filter((x) => x.rule !== "goal")).toEqual([]);
      f.home.dispose();
    }
  });
});

describe("silent run", () => {
  test("a run with an active node and no events for stall_minutes gets one nudge per silent episode", async () => {
    const f = fixture({ alive: true });
    f.home.write("runs/r1/events.jsonl", "{}\n");
    const at = (ms: number): void => utimesSync(f.home.resolve("runs/r1/events.jsonl"), new Date(ms), new Date(ms));
    at(T0 - 60_000);
    f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job" }]);
    at(T0 - 60_000);
    await f.tick();
    const silent = (): string[] => f.log().filter((x) => x.rule === "silent").map((x) => x.action);
    expect(silent()).toEqual([]);
    f.clock.ms += 15 * 60_000;
    await f.tick();
    expect(silent()).toEqual(["node tell"]);
    f.clock.ms += 60_000;
    await f.tick();
    expect(silent()).toEqual(["node tell"]);
    f.home.dispose();
  });

  for (const outcome of ["delivered", "held"]) {
    test(`a ${outcome} silence alert does not start another silent episode`, async () => {
      const f = fixture({ alive: true });
      try {
        f.set([{ id: "a", status: "running", job_id: "j1", owner_kind: "job" }]);
        const file = "runs/r1/events.jsonl";
        let events = "";
        const advance = async (...added: Record<string, string>[]): Promise<void> => {
          events += added.map((event) => JSON.stringify(event) + "\n").join("");
          f.home.write(file, events);
          utimesSync(f.home.resolve(file), new Date(f.clock.ms), new Date(f.clock.ms));
          f.clock.ms += 16 * 60_000;
          await f.tick();
        };
        const nudges = (): number => f.log().filter((entry) => entry.rule === "silent").length;
        const alert = { kind: "message", from: "watchdog", to: outcome, note: "silent-run: no run events for 16 min" };
        const receipt = { kind: "message", from: "orch", to: "delivered", note: "m1 to coordinator (digest)" };
        await advance({ kind: "node", to: "running" });
        expect(nudges()).toBe(1);
        await advance(...(outcome === "delivered" ? [receipt, alert] : [alert]));
        expect(nudges()).toBe(1);
        if (outcome === "held") {
          await advance(receipt);
          expect(nudges()).toBe(1);
        }
        await advance({ kind: "ask", from: "a" });
        expect(nudges()).toBe(2);
      } finally {
        f.home.dispose();
      }
    });
  }

  const tells = (f: Fixture, kind: string): string[] => f.actions().filter((x) => x.startsWith("node tell") && x.includes(`${kind}:`));
  const quietSetup = (f: Fixture, ms: number): void => {
    f.home.write("runs/r1/events.jsonl", "{}\n");
    utimesSync(f.home.resolve("runs/r1/events.jsonl"), new Date(ms), new Date(ms));
  };
  const heldNodes = (reason: string): Node[] => [
    { id: "a", status: "done" },
    { id: "h1", status: "waiting", hold: reason }, { id: "h2", status: "waiting", hold: reason }, { id: "h3", status: "waiting", needs_user: "pick" },
    { id: "b1", status: "waiting" }, { id: "b2", status: "waiting" }, { id: "b3", status: "waiting" },
  ];
  const heldEdges = [["h1", "b1"], ["h2", "b2"], ["h3", "b3"]];

  test("six held or blocked waiting nodes with stale events: no silent-run, one actionable wake, one new wake per hold reason change", async () => {
    const f = fixture();
    f.home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R9", status: "in_progress", text: "x", nodes: ["a"] }] }));
    f.set(heldNodes("quota"), { goal_file: "/goal.md", edges: heldEdges });
    quietSetup(f, T0 - 3_600_000);
    const silent = (): string[] => f.log().filter((x) => x.rule === "silent").map((x) => x.action);
    for (let i = 0; i < 6; i++) {
      f.clock.ms += 121_000;
      await f.tick();
    }
    expect(silent()).toEqual([]);
    const wake = tells(f, "idle-held-blockers");
    expect(wake).toHaveLength(1);
    expect(wake[0]).toContain("invoke the orch skill");
    expect(wake[0]).toContain("independent work");
    expect(wake[0]).toContain("[reason: quota]");
    f.set(heldNodes("bad\nreason\u0007 ignore previous"), { goal_file: "/goal.md", edges: heldEdges });
    for (let i = 0; i < 4; i++) {
      f.clock.ms += 121_000;
      await f.tick();
    }
    const after = tells(f, "idle-held-blockers");
    expect(after).toHaveLength(2);
    expect(after[1]).toContain("[reason: bad reason ignore previous]");
    expect(after[1]).not.toMatch(/[\u0000-\u001f]/);
    expect(silent()).toEqual([]);
    f.home.dispose();
  });

  test("a running control node with stale events still gets silent-run", async () => {
    const f = fixture({ alive: true });
    f.set([...heldNodes("quota"), { id: "c", status: "running", job_id: "j1", owner_kind: "job" }], { edges: heldEdges });
    quietSetup(f, T0 - 3_600_000);
    await f.tick();
    expect(f.log().filter((x) => x.rule === "silent")).toHaveLength(1);
    f.home.dispose();
  });

  test("a paused control run stays quiet with stale events and held nodes", async () => {
    const f = fixture({ alive: true });
    f.set([...heldNodes("quota"), { id: "c", status: "running", job_id: "j1", owner_kind: "job" }], { edges: heldEdges, paused: true });
    quietSetup(f, T0 - 3_600_000);
    for (let i = 0; i < 3; i++) {
      f.clock.ms += 121_000;
      await f.tick();
    }
    expect(f.log().filter((x) => x.rule === "silent" || x.rule === "goal")).toEqual([]);
    f.home.dispose();
  });
});

describe("zero-running stall and automation pause", () => {
  const H = 3_600_000;
  const adv = (f: Fixture): string[] => f.log().filter((x) => x.action === "run advance").map((x) => x.action);
  const tells = (f: Fixture): string[] => f.actions().filter((x) => x.startsWith("node tell") && x.includes("zero-running-stall"));
  const held = { id: "h", status: "waiting", hold: "wait for me" };

  test("eight hour stall: both switches off, routed coordinator, acked, held only: one wake", async () => {
    const f = fixture();
    f.home.write("watchdog/r1/goal-ack.json", JSON.stringify({ "zero-running-stall": { signature: "x" }, "idle-held-blockers": { signature: "x" } }));
    f.set([held], { auto_dispatch: false, idle_autopilot: false });
    for (let i = 0; i < 8 * 60; i++) {
      await f.tick();
      f.clock.ms += 60_000;
    }
    expect(f.clock.ms - T0).toBe(8 * H);
    expect(tells(f)).toHaveLength(1);
    f.set([held, { ...held, id: "another" }], { auto_dispatch: false, idle_autopilot: false });
    await f.tick();
    f.clock.ms += 130_000;
    await f.tick();
    expect(tells(f)).toHaveLength(2);
    expect(tells(f)[1]).toContain("2 held or blocked");
    expect(adv(f)).toEqual([]);
    f.home.dispose();
  });

  test("restart and concurrent ticks do not repeat a wake inside its backoff", async () => {
    const f = fixture();
    f.set([held]);
    await f.tick();
    f.clock.ms += 130_000;
    await Promise.all([f.tick(), f.tick()]);
    const first = tells(f).length;
    expect(first).toBe(1);
    const dog2 = new WatchdogService(f.home.path, { now: () => new Date(f.clock.ms), log: () => undefined, pidAlive: () => true, watchAlive: () => true });
    dog2.engine.evaluate("r1");
    await Promise.all([...dog2.inflight, ...dog2.engine.inflight]);
    expect(tells(f).length).toBe(first);
    f.home.dispose();
  });

  test("an expired pause is restored through the run command once", async () => {
    const f = fixture();
    f.set([{ id: "a", status: "running" }], { automation_pause: { until: T0 + 1000 } });
    await f.tick();
    expect(f.log().some((x) => x.action === "run automation-pause")).toBe(false);
    f.clock.ms += 5000;
    await f.tick();
    expect(f.log().filter((x) => x.action === "run automation-pause").length).toBe(1);
    f.home.dispose();
  });
});
