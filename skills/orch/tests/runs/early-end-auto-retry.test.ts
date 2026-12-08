import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { orch, seedHome, runState, nodeOf, editJson, autoCleanup } from "../helpers";
import { setSpawnNode } from "../../core/adapters/spawn-node.ts";
import type { SpawnJob } from "../../core/adapters/types.ts";
import { EARLY_END_ERROR, EARLY_END_MESSAGE } from "../../core/commands/dispatch.ts";
import { runSync } from "../../core/commands/runs.ts";
autoCleanup();

const seen: SpawnJob[] = [];
let n = 0;
setSpawnNode(async (job) => {
  seen.push(job);
  const id = `fake-job-${++n}`;
  mkdirSync(join(job.home, "jobs", id), { recursive: true });
  return { jobId: id };
});

// A node that `run sync` marked as an early end, due for its auto retry now.
function earlyEndRun(resumes: number): string {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  const o = orch(home);
  o("run", "start", "early end", "--id", "ee");
  o("node", "add", "ee", "a", "a");
  editJson(join(home, "runs/ee/state.json"), (s) => {
    Object.assign(s.nodes[0], { status: "error", adapter: "claude", session: "sess-1", prompt: "do the task", job_id: "old", error: EARLY_END_ERROR, finished: "2026-09-01T00:00:00Z", next_retry_at: "2000-01-01T00:00:00Z", resumes });
  });
  seen.length = 0;
  return home;
}

test("auto retry of an early end resumes the same session once and asks for the handoff", async () => {
  const home = earlyEndRun(0);
  expect(await runSync(["ee"])).toBe(0);
  const node = runState(home, "ee").nodes[0];
  expect(node.status).toBe("running");
  expect(node.resumes).toBe(1);
  expect(nodeOf(home, "ee", "a").attempts[0].retry_mode).toBe("resumed");
  expect(seen[0]?.resumeSession).toBe("sess-1");
  expect(seen[0]?.prompt).toContain(EARLY_END_MESSAGE.slice(0, 40));
});

test("after the one resume, the next auto retry is a normal attempt", async () => {
  const home = earlyEndRun(1);
  expect(await runSync(["ee"])).toBe(0);
  const node = runState(home, "ee").nodes[0];
  expect(node.status).toBe("running");
  expect(node.resumes).toBe(1);
  expect(seen[0]?.prompt).not.toContain(EARLY_END_MESSAGE.slice(0, 40));
});
