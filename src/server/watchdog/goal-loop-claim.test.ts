import { afterEach, beforeEach, expect, test } from "bun:test";
import { utimesSync } from "node:fs";
import { join } from "node:path";

import { watchdogAck } from "../../../skills/orch/core/commands/watchdog-ack";
import { TempHome } from "../test-support/temp-home";
import { readGoalStalls } from "./goal-loop";
import { WatchdogService } from "./watchdog-service";

const START = Date.parse("2026-11-16T10:00:00Z");
const MINUTE = 60_000;
const SLOTS = [0, 5, 20, 50, 110, 170, 230, 290, 350, 410, 470];
const held = { id: "h", status: "waiting", hold: "manual", updated: new Date(START - 5 * MINUTE).toISOString() };
const ready = { id: "a", status: "waiting", prompt: "go" };
const priorHome = process.env.HARNESS_ORCH_HOME;
let home: TempHome;

beforeEach(() => {
  home = TempHome.create();
  process.env.HARNESS_ORCH_HOME = home.path;
});
afterEach(() => {
  if (priorHome === undefined) { delete process.env.HARNESS_ORCH_HOME; }
  else { process.env.HARNESS_ORCH_HOME = priorHome; }
  home.dispose();
});

function setRun(patch: Record<string, unknown>): void {
  home.write("runs/r1/state.json", JSON.stringify({
    run_id: "r1", status: "running", nodes: [held], edges: [], coordinator: { pane_id: "p" },
    auto_dispatch: false, idle_autopilot: false, ...patch,
  }));
}

function worker(crash = "none") {
  let reply = Promise.withResolvers<string[]>();
  const child = Bun.spawn([process.execPath, "--no-install", join(import.meta.dir, "goal-loop-claim-worker.ts"), crash], {
    env: { ...process.env, HARNESS_ORCH_HOME: home.path, ORCH_HERDR: "0" },
    ipc(message: string[]) { reply.resolve(message); },
    timeout: 30_000,
  });
  return {
    child,
    tick(minute: number) {
      reply = Promise.withResolvers<string[]>();
      child.send(START + minute * MINUTE);
      return reply.promise;
    },
  };
}

for (const mode of ["manual", "auto", "pause", "ready ACK"] as const) {
  test(`three processes race every minute for eight hours: ${mode}`, async () => {
    setRun({
      nodes: mode === "ready ACK" ? [ready] : [held],
      auto_dispatch: mode === "auto" || mode === "pause",
      automation_pause: mode === "pause" ? { until: START + 540 * MINUTE } : null,
    });
    const workers = [worker(), worker(), worker()];
    const tells: number[] = [];
    const advances: number[] = [];
    const readyTells: number[] = [];
    try {
      for (let minute = 0; minute < 480; minute++) {
        const calls = (await Promise.all(workers.map((w) => w.tick(minute)))).flat();
        for (const call of calls) {
          if (call.startsWith("node tell r1 coordinator zero-running-stall:")) { tells.push(minute); }
          else if (call.startsWith("node tell r1 coordinator ready-undispatched:")) { readyTells.push(minute); }
          else if (call === "run advance r1") { advances.push(minute); }
          else { expect(call).not.toMatch(/^(node tell|engine start|run (heal|autopilot))/); }
        }
        if (minute === 0 && mode === "manual") {
          expect(await watchdogAck(["r1", "zero-running-stall"])).toBe(0);
        }
        if (minute === 0 && mode === "ready ACK") {
          expect(await watchdogAck(["r1", "ready-undispatched"])).toBe(0);
        }
      }
    } finally {
      for (const { child } of workers) { child.send(-1); }
      expect(await Promise.all(workers.map(({ child }) => child.exited))).toEqual([0, 0, 0]);
    }
    expect(readyTells).toEqual(mode === "ready ACK" ? [0] : []);
    expect(tells).toEqual(mode === "ready ACK" ? SLOTS.map((minute) => minute + 3) : SLOTS);
    expect(advances).toEqual(mode === "auto" ? SLOTS : []);
    expect(readGoalStalls(home.resolve("watchdog/r1")).stalls["zero-running-stall"]?.count).toBe(SLOTS.length);
  }, 40_000);
}

function watchdog(run: (args: string[]) => void) {
  const dog = new WatchdogService(home.path, {
    log: () => undefined, health: () => null, watchAlive: () => true, now: () => new Date(START),
    engineStart: async () => 0, run: async (args) => { run(args); return 0; },
  });
  return async () => {
    dog.engine.evaluate("r1");
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
  };
}

test("a crash before claim publication frees the lock, a crash on dispatch preserves the slot until the next deadline", async () => {
  setRun({});
  expect(await worker("before").child.exited).toBe(71);
  const first = worker("after");
  first.child.send(START);
  expect(await first.child.exited).toBe(72);
  const replacement = worker();
  try {
    const tells = async (minute: number) => (await replacement.tick(minute)).filter((c) => c.startsWith("node tell"));
    expect(await tells(0)).toHaveLength(0);
    expect(await tells(4)).toHaveLength(0);
    expect(await tells(5)).toHaveLength(1);
  } finally {
    replacement.child.send(-1);
    expect(await replacement.child.exited).toBe(0);
  }
});

test("an advance that starts work cancels the stale tell", async () => {
  setRun({ auto_dispatch: true });
  const calls: string[] = [];
  await watchdog((args) => {
    calls.push(args.join(" "));
    if (args[1] === "advance") { setRun({ nodes: [{ id: "h", status: "running" }] }); }
  })();
  expect(calls).toContain("run advance r1");
  expect(calls.filter((call) => call.startsWith("node tell"))).toEqual([]);
});

test("only one service tells for a silent episode", async () => {
  setRun({ nodes: [ready] });
  home.write("runs/r1/events.jsonl", "{}\n");
  const stale = new Date(START - 30 * MINUTE);
  utimesSync(home.resolve("runs/r1/events.jsonl"), stale, stale);
  const calls: string[] = [];
  const tick = () => watchdog((args) => calls.push(args.join(" ")))();
  await Promise.all([tick(), tick(), tick()]);
  expect(calls.filter((call) => call.includes("silent-run:"))).toHaveLength(1);
});

test("takeover shares its slot across services and rechecks the manual switch after heal", async () => {
  setRun({ coordinator: null, auto_dispatch: true, nodes: [] });
  const calls: string[] = [];
  const tick = () => watchdog((args) => {
    calls.push(args.join(" "));
    if (args[1] === "heal") { setRun({ coordinator: null, auto_dispatch: false, nodes: [] }); }
  })();
  await Promise.all([tick(), tick(), tick()]);
  expect(calls.filter((call) => call.startsWith("run heal"))).toEqual(["run heal r1"]);
  expect(calls).not.toContain("run advance r1");
});

test("a live automation pause overrides both enabled switches and takeover", async () => {
  setRun({ coordinator: null, auto_dispatch: true, idle_autopilot: true, automation_pause: { until: START + MINUTE } });
  home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [{ id: "R", status: "partial", nodes: ["h"] }] }));
  const calls: string[] = [];
  const tick = watchdog((args) => calls.push(args.join(" ")));
  await tick();
  await tick();
  expect(calls.filter((call) => /^run (heal|advance|autopilot)/.test(call))).toEqual([]);
  expect(calls.filter((call) => call.includes("zero-running-stall:"))).toHaveLength(1);
});
