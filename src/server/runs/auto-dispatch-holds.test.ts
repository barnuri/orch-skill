import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { reconcileAsync } from "../../../skills/orch/core/runs/node-recovery";
import { autoCleanup, orch, runState, seedHome } from "../../../skills/orch/tests/helpers";
import { engineDir, RunEngine } from "./auto-dispatch";
import type { PauseRun } from "../../../skills/orch/core/runs/automation-pause";

autoCleanup();

const RUN = "guard";

function setup() {
  const home = seedHome();
  const dispatch = orch(home, { ORCH_DIRECT: "1", ORCH_EVENT_ADVANCE: "0" });
  const cli = (...args: string[]): void => {
    const result = dispatch(...args);
    expect(result.rc, result.all).toBe(0);
  };
  cli("run", "start", "Guard test", "--id", RUN);
  cli("node", "add", RUN, "first", "First", "--profile", "p", "--prompt", "work");
  const starts: string[] = [];
  const logs: string[] = [];
  const clock = { ms: Date.now() };
  const engine = (): RunEngine => new RunEngine(home, {
    now: () => new Date(clock.ms),
    log: (line) => logs.push(line),
    start: async (args) => {
      starts.push(args[3] ?? "");
      return 0;
    },
  });
  const current = engine();
  const tick = async (instance: RunEngine = current): Promise<void> => {
    instance.evaluate(RUN);
    await Promise.all(instance.inflight);
  };
  return { home, cli, starts, logs, clock, engine, tick };
}

test("a held node leaves the only slot to its peer until reconciliation releases the hold", async () => {
  const { home, cli, starts, logs, clock, tick } = setup();
  cli("run", "set", RUN, "auto_dispatch", "true");
  cli("run", "set", RUN, "max_parallel", "1");
  cli("node", "hold", RUN, "first", "--kind", "timed", "--reason", "wait", "--owner", "test", "--ttl", "10m");
  cli("node", "add", RUN, "dependent", "Dependent", "--after", "first", "--profile", "p", "--prompt", "later");
  cli("node", "add", RUN, "peer", "Peer", "--parallel", "--profile", "p", "--prompt", "now");
  await tick();
  expect(starts).toEqual(["peer"]);
  expect(logs).toContain(`skip ${RUN} first: temporary hold: timed`);
  clock.ms += 3_600_000;
  await tick();
  expect(starts).toEqual(["peer"]);
  expect(await reconcileAsync(home, RUN, clock.ms)).toBe(1);
  await tick();
  await tick();
  expect(starts).toEqual(["peer", "first"]);
});

test("releasing a timed hold respects manual dispatch and leaves an expired manual hold intact", async () => {
  const { home, cli, starts, clock, tick } = setup();
  cli("run", "set", RUN, "auto_dispatch", "false");
  cli("node", "hold", RUN, "first", "--kind", "manual", "--reason", "review", "--owner", "test", "--ttl", "10m");
  cli("node", "add", RUN, "peer", "Peer", "--parallel", "--profile", "p", "--prompt", "work");
  cli("node", "hold", RUN, "peer", "--kind", "timed", "--reason", "wait", "--owner", "test", "--ttl", "10m");
  clock.ms += 3_600_000;
  expect(await reconcileAsync(home, RUN, clock.ms)).toBe(1);
  await tick();
  expect(starts).toEqual([]);
  cli("run", "set", RUN, "auto_dispatch", "true");
  await tick();
  expect(starts).toEqual(["peer"]);
});

for (const enabled of [true, false]) {
  test(`a live pause blocks dispatch and preserves the manual choice auto_dispatch=${enabled} at expiry`, async () => {
    const { home, cli, starts, logs, clock, tick, engine } = setup();
    cli("run", "set", RUN, "auto_dispatch", String(!enabled));
    cli("run", "set", RUN, "idle_autopilot", String(enabled));
    cli("run", "automation-pause", RUN, "1s");
    cli("run", "set", RUN, "auto_dispatch", String(enabled));
    cli("run", "set", RUN, "idle_autopilot", String(!enabled));
    const state: PauseRun = runState(home, RUN);
    expect(state.auto_dispatch).toBe(enabled);
    expect(state.automation_pause?.restore).toEqual({});
    const until = state.automation_pause?.until;
    if (until === undefined) { throw new Error("Missing pause deadline"); }
    clock.ms = until - 1;
    await tick();
    await tick(engine());
    expect(starts).toEqual([]);
    expect(existsSync(join(engineDir(home, RUN), "claims"))).toBe(false);
    if (enabled) { expect(logs).toContain(`skip ${RUN} first: automation paused`); }

    clock.ms = until;
    await tick();
    const expected = enabled ? ["first"] : [];
    expect(starts).toEqual(expected);
    await Bun.sleep(Math.max(0, until - Date.now()));
    cli("run", "automation-pause", RUN, "--expire");
    expect(runState(home, RUN)).toMatchObject({ auto_dispatch: enabled, idle_autopilot: !enabled, automation_pause: null });
    await tick(engine());
    expect(starts).toEqual(expected);
  });
}
