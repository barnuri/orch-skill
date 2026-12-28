import { test, expect } from "bun:test";
import { join } from "node:path";
import { appendFileSync, mkdirSync } from "node:fs";
import { orch, seedHome, runState, editJson, tempDir, autoCleanup } from "../helpers";
import { setSpawnNode } from "../../core/adapters/spawn-node.ts";
import { retryDispatch, WAKE_TRANSIENT_RC } from "../../core/commands/dispatch.ts";
autoCleanup();

let n = 0;
setSpawnNode(async (job) => {
  const id = `fake-job-${++n}`;
  mkdirSync(join(job.home, "jobs", id), { recursive: true });
  return { jobId: id };
});
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

function setup(node: Record<string, unknown> = {}, run: Record<string, unknown> = {}, trip = false) {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  const repo = tempDir("orch-repo-");
  const o = orch(home);
  o("run", "start", "w", "--id", "w");
  for (const id of ["a", "b", "d1", "d2", "d3"]) o("node", "add", "w", id, id, "--profile", "claude-default");
  const t = Date.now() - 5 * 60_000;
  editJson(join(home, "runs/w/state.json"), (s) => {
    Object.assign(s.nodes.find((x: any) => x.id === "a"), { status: "error", error: "ended early without handoff", prompt: "do it", session: "sess-1", adapter: "claude", next_retry_at: iso(Date.now() - 60_000), attempts: [], ...node });
    if (trip) for (const [i, id] of ["d1", "d2", "d3"].entries()) Object.assign(s.nodes.find((x: any) => x.id === id), { status: "error", error: `crash ${id}`, prompt: "p", finished: iso(t + i * 1000 + 10_000) });
    Object.assign(s, { repo, ...run });
  });
  if (trip) for (const [i, id] of ["d1", "d2", "d3"].entries()) {
    appendFileSync(join(home, "runs/w/events.jsonl"), JSON.stringify({ at: iso(t + i * 1000), kind: "status", node: id, from: "waiting", to: "running", note: null, by: "cli" }) + "\n");
    appendFileSync(join(home, "runs/w/events.jsonl"), JSON.stringify({ at: iso(t + i * 1000 + 10_000), kind: "status", node: id, from: "running", to: "error", note: `crash ${id}\nstack`, by: "watchdog" }) + "\n");
  }
  return home;
}
async function retry(home: string, wake: boolean, early = true) {
  const orig = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = () => true;
  try { return await retryDispatch(home, "w", "a", "", false, "early end, resumed", "msg", false, early, wake); }
  finally { (process.stderr as any).write = orig; }
}
const status = (home: string) => runState(home, "w").nodes.find((x: any) => x.id === "a").status;

for (const wake of [false, true]) {
  const p = wake ? "wake" : "transition";
  test(`${p}: tripped breaker is transient and keeps the node in error`, async () => {
    const home = setup({}, {}, true);
    expect((await retry(home, wake)).rc).toBe(WAKE_TRANSIENT_RC);
    expect(status(home)).toBe("error");
  });
  test(`${p}: full run slot is transient`, async () => {
    const home = setup({}, { max_parallel: 1 });
    editJson(join(home, "runs/w/state.json"), (s) => { Object.assign(s.nodes.find((x: any) => x.id === "b"), { status: "running", job_id: "j-b" }); });
    expect((await retry(home, wake)).rc).toBe(WAKE_TRANSIENT_RC);
    expect(status(home)).toBe("error");
  });
  test(`${p}: hold refuses`, async () => {
    const home = setup({ hold: "x" });
    expect((await retry(home, wake)).rc).toBe(2);
    expect(status(home)).toBe("error");
  });
  test(`${p}: clear gates resume`, async () => {
    const home = setup();
    expect((await retry(home, wake)).rc).toBe(0);
    expect(status(home)).toBe("running");
  });
}
test("manual retry needs --force past a hold and ignores the slot limit", async () => {
  const home = setup({ hold: "x" }, { max_parallel: 1 });
  expect((await retry(home, false, false)).rc).toBe(2);
  expect((await retryDispatch(home, "w", "a", "", false, "operator override", "msg", true, false, false)).rc).toBe(0);
});
