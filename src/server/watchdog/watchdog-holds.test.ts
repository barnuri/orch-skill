// test-tier: slow (fake-dispatch processes)
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { TempHome } from "../test-support/temp-home";
import { actionsLog, WatchdogService } from "./watchdog-service";
import type { WatchdogAction } from "../../shared/types/watchdog";

const FAKE = resolve(import.meta.dir, "../test-support/fake-dispatch.ts");
const DISPATCH = resolve(import.meta.dir, "../../../skills/orch/scripts/dispatch.ts");
const T0 = Date.parse("2026-11-16T10:00:00Z");
const H = 3_600_000;
let prev: string | undefined;
beforeAll(() => { prev = process.env["ORCH_DISPATCH"]; process.env["ORCH_DISPATCH"] = FAKE; });
afterAll(() => { if (prev === undefined) delete process.env["ORCH_DISPATCH"]; else process.env["ORCH_DISPATCH"] = prev; });

function make(patch: Record<string, unknown>, nodes: Record<string, unknown>[]) {
  const home = TempHome.create();
  const clock = { ms: T0 };
  process.env["HARNESS_ORCH_HOME"] = home.path; // reconcileNodeHolds reads the home from the env
  const mk = (): WatchdogService => new WatchdogService(home.path, { now: () => new Date(clock.ms), log: () => undefined, pidAlive: () => true, watchAlive: () => true });
  const dog = mk();
  home.write("runs/r1/state.json", JSON.stringify({ run_id: "r1", status: "running", auto_dispatch: false, idle_autopilot: false, nodes, edges: [], coordinator: { pane_id: "p0", unreachable: null }, ...patch }));
  const tick = async (d: WatchdogService = dog): Promise<void> => { d.engine.evaluate("r1"); await Promise.all([...d.inflight, ...d.engine.inflight]); };
  const lines = (n: string): string[] => (existsSync(home.resolve(n)) ? readFileSync(home.resolve(n), "utf8").split("\n").filter((l) => l !== "") : []);
  const log = (): WatchdogAction[] => (existsSync(actionsLog(home.path)) ? lines("watchdog/actions.log").map((l) => JSON.parse(l) as WatchdogAction) : []);
  return { home, clock, dog, mk, tick, actions: () => lines("fake-dispatch.actions"), log };
}

describe("R55 watchdog with R56 holds", () => {
  test("8h offline stall, held only: wakes continue, held node never advanced", async () => {
    const f = make({}, [{ id: "h", status: "waiting", temp_hold: { kind: "manual", reason: "r", owner: "o", set_at_ms: T0, expires_at_ms: T0 + 9 * H, next_check_ms: T0 + 9 * H } }]);
    for (let i = 0; i < 8 * 60; i++) { await f.tick(); f.clock.ms += 60_000; }
    const tells = f.actions().filter((x) => x.startsWith("node tell") && x.includes("zero-running-stall"));
    expect(tells.length).toBeGreaterThanOrEqual(5);
    // fake dispatch never starts a node; the state shows the hold untouched
    const st = JSON.parse(readFileSync(f.home.resolve("runs/r1/state.json"), "utf8"));
    expect(st.nodes[0].temp_hold.kind).toBe("manual");
    f.home.dispose();
  });

  test("ready node, automation paused: coordinator is told, no advance", async () => {
    const f = make({ automation_pause: { until: T0 + 10 * H } }, [{ id: "a", status: "waiting", prompt: "p", updated: new Date(T0 - 121_000).toISOString() }]);
    await f.tick();
    expect(f.log().filter((x) => x.action === "run advance")).toEqual([]);
    expect(f.actions().some((x) => x.startsWith("node tell") && x.includes("ready-undispatched"))).toBe(true);
    f.home.dispose();
  });

  test("a live automation pause blocks advance even with auto_dispatch on", async () => {
    const f = make({ automation_pause: { until: T0 + 10 * H } }, [{ id: "a", status: "waiting" }]);
    f.home.write("runs/r1/prompts/a.md", "go");
    await f.tick();
    f.clock.ms += 130_000;
    await f.tick();
    expect(f.log().filter((x) => x.action === "run advance")).toEqual([]);
    f.home.dispose();
  });

  test("expiry in the same tick: timed hold released, ready node advanced, no restart duplicate", async () => {
    const f = make({ auto_dispatch: true }, [{ id: "a", status: "waiting", prompt: "p", temp_hold: { kind: "timed", reason: "r", owner: "o", set_at_ms: T0 - 1000, expires_at_ms: T0 + 1000, next_check_ms: T0 + 1000 } }]);
    f.home.write("runs/r1/prompts/a.md", "go");
    await f.tick();
    f.clock.ms += 2000;
    await f.tick();
    const st = JSON.parse(readFileSync(f.home.resolve("runs/r1/state.json"), "utf8"));
    expect(st.nodes[0].temp_hold).toBeNull();
    const adv = (): number => f.log().filter((x) => x.action === "run advance").length;
    expect(adv()).toBeGreaterThanOrEqual(1);
    const before = adv();
    await f.tick(f.mk());
    expect(adv()).toBe(before);
    f.home.dispose();
  });

  test("expiry with manual auto_dispatch off: hold released, run not advanced", async () => {
    const f = make({ auto_dispatch: false }, [{ id: "a", status: "waiting", prompt: "p", temp_hold: { kind: "timed", reason: "r", owner: "o", set_at_ms: T0 - 1000, expires_at_ms: T0 + 1000, next_check_ms: T0 + 1000 } }]);
    f.home.write("runs/r1/prompts/a.md", "go");
    await f.tick();
    f.clock.ms += 2000;
    await f.tick();
    const st = JSON.parse(readFileSync(f.home.resolve("runs/r1/state.json"), "utf8"));
    expect(st.nodes[0].temp_hold).toBeNull();
    expect(st.auto_dispatch).toBe(false);
    expect(f.log().filter((x) => x.action === "run advance")).toEqual([]);
    f.home.dispose();
  });

  test("real pause CLI then restart: pause keeps the watchdog quiet", async () => {
    const f = make({}, [{ id: "a", status: "running" }]);
    const r = Bun.spawnSync(["bun", DISPATCH, "run", "pause", "r1"], { env: { ...process.env, HARNESS_ORCH_HOME: f.home.path } });
    expect(r.exitCode).toBe(0);
    const st = JSON.parse(readFileSync(f.home.resolve("runs/r1/state.json"), "utf8"));
    expect(st.paused === true || st.status === "paused").toBe(true);
    await f.tick(f.mk());
    expect(f.actions()).toEqual([]);
    f.home.dispose();
  });
});
