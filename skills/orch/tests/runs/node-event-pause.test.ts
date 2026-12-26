import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { autoCleanup, handoff, nodeOf, orch, runState, seedHome, waitUntil } from "../helpers";
import type { PauseRun } from "../../core/runs/automation-pause.ts";

autoCleanup();

const RUN = "event-pause";

function setup() {
  const home = seedHome();
  const start = join(home, "fake-start.ts");
  const load = join(home, "load");
  writeFileSync(start, `if (process.argv[2] !== "start") { process.exit(2); } console.log("fake-job");`);
  writeFileSync(load, "0");
  const dispatch = orch(home, {
    ORCH_DIRECT: "1", ORCH_EVENT_ADVANCE: "1", ORCH_IN_ADVANCE: undefined,
    ORCH_DISPATCH: start, ORCH_WORKER_RUNTIME: "local", ORCH_LOAD_FILE: load,
    ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0",
  });
  const cli = (...args: string[]): string => {
    const result = dispatch(...args);
    expect(result.rc, result.all).toBe(0);
    return result.out;
  };
  cli("run", "start", "Event pause", "--id", RUN);
  cli("node", "add", RUN, "first", "First");
  cli("node", "add", RUN, "next", "Next", "--after", "first", "--prompt", "work", "--profile", "fake");
  cli("node", "update", RUN, "first", "running", "--owner", "coordinator");
  handoff(home, RUN, "first");
  const state = (): PauseRun => runState(home, RUN);
  const next = () => nodeOf(home, RUN, "next");
  return { cli, state, next };
}

test("a live pause blocks automatic advance on done and result but allows manual advance", () => {
  const { cli, state, next } = setup();
  cli("run", "set", RUN, "auto_dispatch", "true");
  cli("run", "automation-pause", RUN, "1h");
  cli("run", "set", RUN, "auto_dispatch", "true");
  const pause = state().automation_pause;
  expect(pause?.until).toBeGreaterThan(Date.now());
  cli("node", "update", RUN, "first", "done");
  expect(next().status).toBe("waiting");
  cli("node", "result", RUN, "first", "--verdict", "full", "--summary", "finished");
  expect(next().status).toBe("waiting");
  expect(cli("run", "advance", RUN)).toContain("dispatched: next");
  expect(next()).toMatchObject({ status: "running", job_id: "fake-job" });
  expect(state()).toMatchObject({ auto_dispatch: true, automation_pause: pause });
});

for (const enabled of [true, false]) {
  test(`events honor auto_dispatch=${enabled} at expiry before pause cleanup`, async () => {
    const { cli, state, next } = setup();
    cli("run", "set", RUN, "auto_dispatch", String(!enabled));
    cli("run", "set", RUN, "idle_autopilot", String(enabled));
    cli("run", "automation-pause", RUN, "1s");
    cli("run", "set", RUN, "auto_dispatch", String(enabled));
    cli("run", "set", RUN, "idle_autopilot", String(!enabled));
    const pause = state().automation_pause;
    if (!pause) { throw new Error("Missing automation pause"); }
    expect(pause.restore).toEqual({});
    expect(await waitUntil(() => Date.now() >= pause.until, 3)).toBe(true);
    cli("node", "update", RUN, "first", "done");
    expect(next().status).toBe(enabled ? "running" : "waiting");
    const choices = { auto_dispatch: enabled, idle_autopilot: !enabled };
    expect(state()).toMatchObject({ ...choices, automation_pause: pause });
    cli("run", "automation-pause", RUN, "--expire");
    expect(state()).toMatchObject({ ...choices, automation_pause: null });
  });
}

test("a run without pause metadata advances on result only after opting into auto_dispatch", () => {
  const { cli, state, next } = setup();
  expect(state().automation_pause).toBeUndefined();
  cli("node", "update", RUN, "first", "done");
  expect(next().status).toBe("waiting");
  cli("run", "set", RUN, "auto_dispatch", "true");
  cli("node", "result", RUN, "first", "--verdict", "full", "--summary", "finished");
  expect(next()).toMatchObject({ status: "running", job_id: "fake-job" });
});
