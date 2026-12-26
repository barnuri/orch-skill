import { test, expect } from "bun:test";
import { DISPATCH, orch, seedHome, runState, autoCleanup } from "../helpers";
autoCleanup();

const sw = (home: string) => { const s = runState(home, "ap-1"); return [s.auto_dispatch, s.idle_autopilot, s.automation_pause ?? null]; };

test("run automation-pause: start, --end, early --expire, expiry restore", async () => {
  const home = seedHome(), o = orch(home);
  o("run", "start", "AP", "--id", "ap-1");
  expect(o("run", "set", "ap-1", "auto_dispatch", "true").rc).toBeLessThan(4);
  const before = runState(home, "ap-1").auto_dispatch;
  expect(o("run", "automation-pause", "ap-1").rc).toBe(2);
  expect(o("run", "automation-pause", "ap-1", "zzz").rc).toBe(2);
  expect(o("run", "automation-pause", "nope", "1h").rc).toBe(2);
  const s = o("run", "automation-pause", "ap-1", "1h");
  expect(s.rc).toBe(0); expect(s.out).toMatch(/automation paused until/);
  expect(runState(home, "ap-1").auto_dispatch).toBe(false);
  expect(runState(home, "ap-1").automation_pause).toBeTruthy();
  // not due: --expire changes nothing
  expect(o("run", "automation-pause", "ap-1", "--expire").out).toMatch(/nothing to restore/);
  expect(runState(home, "ap-1").auto_dispatch).toBe(false);
  // --end restores now, then is idempotent
  const e = o("run", "automation-pause", "ap-1", "--end");
  expect(e.rc).toBe(0);
  const [ad, , p] = sw(home);
  expect(ad === true).toBe(before === true); expect(p).toBeNull();
  expect(o("run", "automation-pause", "ap-1", "--end").out).toMatch(/nothing to restore/);
});

test("run automation-pause: expiry restores once under concurrent --expire", async () => {
  const home = seedHome(), o = orch(home);
  o("run", "start", "AP", "--id", "ap-1");
  o("run", "set", "ap-1", "auto_dispatch", "true");
  const was = runState(home, "ap-1").auto_dispatch === true;
  expect(o("run", "automation-pause", "ap-1", "1s").rc).toBe(0);
  await Bun.sleep(1300);
  // each spawn is a fresh process (restart); race four of them
  const procs = Array.from({ length: 4 }, () => Bun.spawn([process.execPath, DISPATCH, "run", "automation-pause", "ap-1", "--expire"], { env: { ...process.env, HARNESS_ORCH_HOME: home }, stdout: "pipe", stderr: "pipe" }));
  const outs = await Promise.all(procs.map(async (p) => { const t = await new Response(p.stdout).text(); await p.exited; expect(p.exitCode).toBe(0); return t; }));
  expect(outs.filter((t) => /automation restored/.test(t)).length).toBe(1);
  expect(outs.length).toBe(4);
  const st = runState(home, "ap-1");
  expect(st.auto_dispatch === true).toBe(was);
  expect(st.automation_pause ?? null).toBeNull();
  const restored = (await Bun.file(`${home}/runs/ap-1/events.jsonl`).text().catch(() => "")).split("\n").filter((l) => l.includes("automation restored")).length;
  expect(restored).toBe(1);
});
