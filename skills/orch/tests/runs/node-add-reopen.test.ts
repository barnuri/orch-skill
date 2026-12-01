import { test, expect } from "bun:test";
import { orch, seedHome, autoCleanup } from "../helpers";
import { loadRun } from "../../core/state/store.ts";
autoCleanup();

test("node add on a finished run reopens it", async () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "reopen run").out.trim();
  expect(o("node", "add", R, "a", "A").rc).toBe(0);
  expect(o("node", "update", R, "a", "skipped", "--force", "--reason", "x").rc).toBe(0);
  const run = (await loadRun(home, R))!;
  run.status = "done";
  run.finished = "2026-01-01T00:00:00Z";
  await Bun.write(`${home}/runs/${R}/state.json`, JSON.stringify(run));
  expect(o("node", "add", R, "b", "B").rc).toBe(0);
  const after = (await loadRun(home, R))!;
  expect(after.status).toBe("running");
  expect(after.finished).toBeNull();
});
