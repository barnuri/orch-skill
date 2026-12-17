import { test, expect } from "bun:test";
import { join } from "node:path";
import { appendFileSync, mkdirSync } from "node:fs";
import { orch, seedHome, runState, editJson, tempDir, autoCleanup } from "../helpers";
import { setSpawnNode } from "../../core/adapters/spawn-node.ts";
import { dispatchNodeJob, retryDispatch } from "../../core/commands/dispatch.ts";
autoCleanup();

let n = 0;
setSpawnNode(async (job) => {
  const id = `fake-job-${++n}`;
  mkdirSync(join(job.home, "jobs", id), { recursive: true });
  return { jobId: id };
});

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

// Three nodes on claude-default that died 10 s after they started, a few minutes ago, plus a waiting node.
function tripped(): { home: string; repo: string } {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  const repo = tempDir("orch-repo-");
  const o = orch(home);
  o("run", "start", "breaker", "--id", "br");
  for (const id of ["d1", "d2", "d3", "next"]) o("node", "add", "br", id, id, "--profile", "claude-default");
  const t = Date.now() - 5 * 60_000;
  editJson(join(home, "runs/br/state.json"), (s) => {
    for (const [i, id] of ["d1", "d2", "d3"].entries()) Object.assign(s.nodes.find((x: any) => x.id === id), { status: "error", error: `crash ${id}`, prompt: "do it", finished: iso(t + i * 1000 + 10_000) });
    s.repo = repo;
  });
  for (const [i, id] of ["d1", "d2", "d3"].entries()) {
    appendFileSync(join(home, "runs/br/events.jsonl"), JSON.stringify({ at: iso(t + i * 1000), kind: "status", node: id, from: "waiting", to: "running", note: null, by: "cli" }) + "\n");
    appendFileSync(join(home, "runs/br/events.jsonl"), JSON.stringify({ at: iso(t + i * 1000 + 10_000), kind: "status", node: id, from: "running", to: "error", note: `crash ${id}\nstack`, by: "watchdog" }) + "\n");
  }
  return { home, repo };
}

test("node dispatch refuses a tripped profile; --force dispatches anyway", async () => {
  const { home, repo } = tripped();
  const errs: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = (s: string) => (errs.push(String(s)), true);
  let refused, forced;
  try {
    refused = await dispatchNodeJob(home, "br", "next", ["--profile", "claude-default", "go"], { repo });
    forced = await dispatchNodeJob(home, "br", "next", ["--profile", "claude-default", "go"], { repo, force: true });
  } finally {
    (process.stderr as any).write = orig;
  }
  expect(refused.rc).toBe(2);
  const msg = errs.join("");
  expect(msg).toContain("profile claude-default is tripped: 3 nodes");
  expect(msg).toContain("d1, d2, d3");
  expect(msg).toContain("newest error: crash d3");
  expect(msg).toContain("pass --force to dispatch anyway or pick another profile");
  expect(forced.rc).toBe(0);
  expect(runState(home, "br").nodes.find((x: any) => x.id === "next").status).toBe("running");
});

test("node retry refuses a tripped profile and leaves the node in error; another profile or --force goes through", async () => {
  const { home } = tripped();
  const refused = await retryDispatch(home, "br", "d1", "", false, "manual retry", "", false);
  expect(refused.rc).toBe(2);
  expect(runState(home, "br").nodes.find((x: any) => x.id === "d1").status).toBe("error");
  const other = await retryDispatch(home, "br", "d2", "claude-haiku", false, "manual retry", "", false);
  expect(other.rc).toBe(0);
  const forced = await retryDispatch(home, "br", "d1", "", false, "manual retry", "", true);
  expect(forced.rc).toBe(0);
});
