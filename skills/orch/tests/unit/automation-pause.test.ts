import { describe, expect, test } from "bun:test";
import { applyPause, endPause, noteManualSwitch, parseDuration, pauseExpired, type PauseRun } from "../../core/runs/automation-pause.ts";

describe("automation pause", () => {
  test("restores only switches that were on", () => {
    const r: PauseRun = { auto_dispatch: true, idle_autopilot: false };
    applyPause(r, 0, 60_000);
    expect(r.auto_dispatch).toBe(false);
    expect(endPause(r, 30_000)).toEqual([]);
    expect(endPause(r, 60_000)).toEqual(["auto_dispatch"]);
    expect(r.auto_dispatch).toBe(true);
    expect(r.idle_autopilot).toBe(false);
    expect(r.automation_pause).toBeNull();
  });
  test("a manual choice during the pause wins", () => {
    const r: PauseRun = { auto_dispatch: true, idle_autopilot: true };
    applyPause(r, 0, 60_000);
    r.auto_dispatch = false; noteManualSwitch(r, "auto_dispatch");
    endPause(r, 70_000);
    expect(r.auto_dispatch).toBe(false);
    expect(r.idle_autopilot).toBe(true);
  });
  test("a second pause keeps the original restore list; expiry is idempotent", () => {
    const r: PauseRun = { auto_dispatch: true, idle_autopilot: false };
    applyPause(r, 0, 60_000);
    applyPause(r, 10_000, 60_000);
    expect(r.automation_pause?.restore.auto_dispatch).toBe(true);
    expect(pauseExpired(r, 69_000)).toBe(false);
    expect(endPause(r, 70_000)).toEqual(["auto_dispatch"]);
    expect(endPause(r, 80_000)).toEqual([]);
  });
  test("unset idle_autopilot returns to unset", () => {
    const r: PauseRun = {};
    applyPause(r, 0, 1000);
    expect(r.idle_autopilot).toBe(false);
    endPause(r, 5000);
    expect("idle_autopilot" in r).toBe(false);
  });
  test("durations", () => {
    expect(parseDuration("2h")).toBe(7_200_000);
    expect(parseDuration("x")).toBeNull();
  });
});
