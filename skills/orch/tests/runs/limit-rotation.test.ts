import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { orch, seedHome, runState, nodeOf, editJson, autoCleanup } from "../helpers";
import { setSpawnNode } from "../../core/adapters/spawn-node.ts";
import { runSync } from "../../core/commands/runs.ts";
import { limitFailure } from "../../core/runs/limit-failure.ts";
import { attemptsAllow } from "../../core/runs/retry-eligibility.ts";
autoCleanup();

let jobs = 0;
setSpawnNode(async (job) => {
  const id = `fake-job-${++jobs}`;
  mkdirSync(join(job.home, "jobs", id), { recursive: true });
  return { jobId: id };
});

const SPENT = "budget_exceeded: the upstream budget or credits are spent";
const ago = (secs: number) => new Date(Date.now() - secs * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const failed = (profile: string, secs: number, error = SPENT) => ({ job_id: `old-${profile}-${secs}`, profile, error, finished: ago(secs), log_tail: [] });

function limitRun(node: Record<string, unknown>, profiles: Record<string, unknown> = {}): string {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  const o = orch(home);
  const base = { harness: "claude", model: "m", enabled: true, flags: [], env: {}, auth: [], fallback: null };
  editJson(join(home, "profiles.json"), (p) => {
    p.settings.disabled_harnesses = [];
    p.profiles = {
      "free-a": { ...base, cost: "free", priority: 9 },
      "free-b": { ...base, cost: "free", priority: 8 },
      paid: { ...base, cost: "metered", priority: 10 },
      local: { ...base, harness: "ollama", cost: "free", priority: 10 },
      ...profiles,
    };
  });
  o("run", "start", "limits", "--id", "lim");
  o("node", "add", "lim", "a", "a", "--profile", "free-a");
  editJson(join(home, "runs/lim/state.json"), (s) => {
    Object.assign(s.nodes[0], { status: "error", adapter: "claude", profile: "free-a", prompt: "do it", job_id: "old", error: SPENT, finished: ago(60), next_retry_at: "2000-01-01T00:00:00Z", ...node });
  });
  return home;
}

test("a spent budget moves to another free profile, never to a paid or local one", async () => {
  const home = limitRun({});
  expect(await runSync(["lim"])).toBe(0);
  expect(nodeOf(home, "lim", "a").profile).toBe("free-b");
  expect(runState(home, "lim").nodes[0].status).toBe("running");
});

test("all free profiles limited: the node waits for the first cooldown to end", async () => {
  const home = limitRun({ attempts: [failed("free-b", 600)] });
  expect(await runSync(["lim"])).toBe(0);
  const node = runState(home, "lim").nodes[0];
  expect(node.status).toBe("error");
  const wait = Date.parse(node.next_retry_at) - Date.now();
  expect(wait).toBeGreaterThan(15 * 60_000);
  expect(wait).toBeLessThan(21 * 60_000);
});

test("a recovered profile is used again", async () => {
  const home = limitRun({ attempts: [failed("free-b", 7200)] });
  expect(await runSync(["lim"])).toBe(0);
  expect(nodeOf(home, "lim", "a").profile).toBe("free-b");
});

test("a held node is not retried", async () => {
  const home = limitRun({ hold: "paused by user" });
  expect(await runSync(["lim"])).toBe(0);
  expect(runState(home, "lim").nodes[0].status).toBe("error");
});

test("a node with a model pin keeps its profile", async () => {
  const home = limitRun({ dispatch_args: ["--model", "m"] });
  expect(await runSync(["lim"])).toBe(0);
  expect(nodeOf(home, "lim", "a").profile).toBe("free-a");
});

test("test output that quotes a limit is not a provider limit", () => {
  expect(limitFailure({ error: "verification failed", log_tail: ["429 rate limit"] })).toBe(false);
  expect(limitFailure({ error: "exit=1", log_tail: ["2 fail", SPENT] })).toBe(false);
  expect(limitFailure({ error: "exit=1", log_tail: ["added the quota column"] })).toBe(false);
  expect(limitFailure({ error: "API Error: budget_exceeded" })).toBe(true);
});

test("limit failures do not use up max_attempts", () => {
  expect(attemptsAllow(2, { attempts: [failed("free-a", 1), failed("free-b", 1)] })).toBe(true);
  expect(attemptsAllow(2, { attempts: [failed("free-a", 1, "exit=1")] })).toBe(false);
});
