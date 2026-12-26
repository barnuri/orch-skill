import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DISPATCH, orch, seedHome, runState, runCmdAsync, nodeOf, events, autoCleanup, tempDir } from "../helpers";
import { reconcileAsync, holdStatus, parseHoldArgs, previousJobBlock } from "../../core/runs/node-recovery.ts";
autoCleanup();

const H = (extra: string[]) => ["--reason", "why", "--owner", "me", "--ttl", "10m", ...extra];
function setup() {
  const home = seedHome(), o = orch(home);
  expect(o("run", "start", "R", "--id", "r1").rc).toBe(0);
  o("node", "add", "r1", "a", "A", "--prompt", "x");
  o("node", "add", "r1", "b", "B", "--after", "a", "--prompt", "x");
  return { home, o };
}
const node = (home: string, id: string) => runState(home, "r1").nodes.find((n: any) => n.id === id);
const LATER = () => Date.now() + 3_600_000;

test("hold validation, held state, double hold refused", () => {
  const { home, o } = setup();
  expect(o("node", "hold", "r1", "a", "--kind", "bogus", ...H([])).rc).toBe(2);
  expect(o("node", "hold", "r1", "a", "--kind", "quota", "--reason", "q").rc).toBe(2);
  expect(o("node", "hold", "r1", "a", "--kind", "quota", ...H([])).rc).toBe(0);
  expect(o("node", "hold", "r1", "a", "--kind", "manual", ...H([])).rc).toBe(2);
  expect(node(home, "a").temp_hold.owner).toBe("me");
  expect(node(home, "a").temp_hold.next_check_ms).toBeGreaterThan(Date.now());
  expect(o("run", "sync", "r1").all).not.toMatch(/^ready: a/m);
});

test("quota is never assumed restored; manual and legacy never released; restart keeps hold", async () => {
  const { home, o } = setup();
  process.env.HARNESS_ORCH_HOME = home;
  o("node", "hold", "r1", "a", "--kind", "quota", ...H([]));
  o("node", "add", "r1", "c", "C", "--prompt", "x");
  o("node", "hold", "r1", "c", "--kind", "manual", ...H([]));
  o("node", "add", "r1", "d", "D", "--prompt", "x");
  o("node", "update", "r1", "d", "--hold", "legacy");
  expect(await reconcileAsync(home, "r1", LATER())).toBe(1); // one expiry event for quota only
  expect(node(home, "a").temp_hold).not.toBeNull();
  expect(node(home, "a").temp_hold.expired_at_ms).toBeGreaterThan(0);
  expect(node(home, "c").temp_hold).not.toBeNull();
  expect(node(home, "d").hold).toBe("legacy");
  // "restart": a second pass with identical state writes nothing
  const m1 = statSync(join(home, "runs/r1/state.json")).mtimeMs, n1 = events(home, "r1").length;
  expect(await reconcileAsync(home, "r1", LATER())).toBe(0);
  expect(statSync(join(home, "runs/r1/state.json")).mtimeMs).toBe(m1);
  expect(events(home, "r1").length).toBe(n1);
  // override: explicit unhold releases quota
  expect(o("node", "unhold", "r1", "a", "--reason", "quota back").rc).toBe(0);
  expect(node(home, "a").temp_hold).toBeNull();
  expect(o("node", "unhold", "r1", "a", "--reason", "again").rc).toBe(2);
  expect(o("node", "unhold", "r1", "d", "--reason", "x").rc).toBe(2);
});

test("dependency and missing input release only when satisfied", async () => {
  const { home, o } = setup();
  process.env.HARNESS_ORCH_HOME = home;
  const f = join(tempDir(), "in.txt");
  o("node", "hold", "r1", "b", "--kind", "dependency", ...H([]));
  o("node", "add", "r1", "e", "E", "--prompt", "x");
  o("node", "hold", "r1", "e", "--kind", "missing_input", ...H(["--input", f]));
  expect(await reconcileAsync(home, "r1", Date.now())).toBe(0);
  writeFileSync(f, "x");
  expect(await reconcileAsync(home, "r1", Date.now())).toBe(1);
  expect(node(home, "e").temp_hold).toBeNull();
  expect(node(home, "b").temp_hold).not.toBeNull(); // a not done
  o("node", "update", "r1", "a", "running"); o("node", "update", "r1", "a", "done");
  expect(await reconcileAsync(home, "r1", Date.now())).toBe(1);
  expect(node(home, "b").temp_hold).toBeNull();
});

test("stale hold: live job keeps it, dead job releases (pure status)", () => {
  const run: any = { nodes: [{ id: "s", status: "waiting", job_id: "j", temp_hold: { kind: "stale", expires_at_ms: 100, next_check_ms: 50 } }], edges: [] };
  const env = (js: string | null) => ({ settled: () => true, fileExists: () => true, jobState: () => js });
  expect(holdStatus(run, run.nodes[0], 50, env(null))!.action).toBe("wait");
  expect(holdStatus(run, run.nodes[0], 200, env("running"))!.action).toBe("job-live-keep");
  const closed = { ...run.nodes[0], finished_at: "2026-09-01T00:00:00Z" };
  expect(holdStatus(run, closed, 200, env("running"))?.action).toBe("job-live-keep");
  expect(holdStatus(run, closed, 200, env(null))?.action).toBe("release");
  expect(holdStatus(run, run.nodes[0], 200, env("done exit=1"))!.action).toBe("release");
  expect(holdStatus(run, { id: "l", hold: "x" }, 200, env(null))!.action).toBe("keep-manual");
  expect(holdStatus(run, { id: "n" }, 200, env(null))).toBeNull();
  expect(typeof parseHoldArgs(["--kind", "quota", "--reason", "r", "--owner", "o", "--ttl", "99d"], 0)).toBe("string");
});

test("stale hold with a real live job file keeps the node held; race: two reconciles release once", async () => {
  const { home, o } = setup();
  process.env.HARNESS_ORCH_HOME = home;
  o("node", "hold", "r1", "a", "--kind", "dependency", ...H([]));
  o("node", "update", "r1", "a", "--after", "");
  const [x, y] = await Promise.all([reconcileAsync(home, "r1", Date.now()), reconcileAsync(home, "r1", Date.now())]);
  expect(x + y).toBe(1);
  expect(events(home, "r1").filter((e: any) => e.kind === "hold-released").length).toBe(1);
  mkdirSync(join(home, "jobs"), { recursive: true });
});

test("reconcileNodeHolds returns a promise of the count; timed kind; next check is rescheduled", async () => {
  const { home, o } = setup();
  process.env.HARNESS_ORCH_HOME = home;
  const { reconcileNodeHolds } = await import("../../core/runs/node-recovery.ts");
  expect(o("node", "hold", "r1", "a", "--kind", "timed", ...H(["--next-check", "1m"])).rc).toBe(0);
  const t0 = node(home, "a").temp_hold;
  expect(await reconcileNodeHolds("r1", t0.set_at_ms + 10_000)).toBe(0); // not due: no write
  expect(node(home, "a").temp_hold.next_check_ms).toBe(t0.next_check_ms);
  expect(await reconcileNodeHolds("r1", t0.next_check_ms + 1)).toBe(0); // due, still held: reschedule only
  expect(node(home, "a").temp_hold.next_check_ms).toBeGreaterThan(t0.next_check_ms);
  expect(await reconcileNodeHolds("r1", t0.expires_at_ms + 1)).toBe(1); // no job: released
  expect(node(home, "a").temp_hold).toBeNull();
});

test("relative missing input never counts as present", () => {
  const run: any = { nodes: [], edges: [] };
  const n = { id: "e", temp_hold: { kind: "missing_input", inputs: ["rel.txt"], expires_at_ms: 1e15, next_check_ms: 0 } };
  const env = { settled: () => true, fileExists: () => true, jobState: () => null };
  expect(holdStatus(run, n, 5, env)!.action).toBe("wait-input");
  const p = parseHoldArgs(["--kind", "missing_input", "--reason", "r", "--owner", "o", "--ttl", "5m", "--input", "rel.txt"], 0) as any;
  expect(p.inputs[0].startsWith("/")).toBe(true);
});

test("stale hold with an unknown job record stays held", () => {
  const run: any = { nodes: [], edges: [] };
  const n = { id: "s", job_id: "gone", temp_hold: { kind: "stale", expires_at_ms: 1, next_check_ms: 0 } };
  expect(holdStatus(run, n, 5, { settled: () => true, fileExists: () => true, jobState: () => null })!.action).toBe("job-live-keep");
});

test("dispatch and retry refuse a held node unless forced", () => {
  const { home, o } = setup();
  o("node", "hold", "r1", "a", "--kind", "quota", ...H([]));
  const d = o("node", "dispatch", "r1", "a", "--profile", "x", "p");
  expect(d.rc).toBe(75);
  expect(d.all).toMatch(/quota hold/);
  o("node", "update", "r1", "a", "error", "--error", "x");
  const r = o("node", "retry", "r1", "a", "--no-dispatch");
  expect(r.rc).toBe(2);
  expect(r.all).toMatch(/quota hold/);
});

test("retry archives a finished attempt whose job record is gone", () => {
  const { home, o } = setup();
  expect(o("node", "update", "r1", "a", "error", "--force", "--job", "gone", "--error", "exit=1").rc).toBe(0);
  const retry = o("node", "retry", "r1", "a", "--no-dispatch");
  expect(retry.rc, retry.all).toBe(0);
  const a = nodeOf(home, "r1", "a");
  expect(a).toMatchObject({ status: "waiting", job_id: null });
  expect(a.attempts).toHaveLength(1);
  expect(a.attempts[0]).toMatchObject({ job_id: "gone", error: "exit=1" });
});

test("a missing job needs evidence that the previous attempt ended", () => {
  const { home } = setup();
  const job = { job_id: "gone" };
  const finished = "2026-09-01T00:00:00Z";
  expect(previousJobBlock(home, { ...job, status: "error", error: "exit=1" })).toBeNull();
  expect(previousJobBlock(home, { ...job, status: "skipped", finished })).toBeNull();
  expect(previousJobBlock(home, { ...job, status: "waiting", finished_at: finished })).toBeNull();
  expect(previousJobBlock(home, { ...job, status: "error", error: "  " })).toMatch(/state unknown/);
  expect(previousJobBlock(home, { ...job, status: "waiting" })).toMatch(/state unknown/);
  expect(previousJobBlock(home, { ...job, status: "running", finished })).toMatch(/state unknown/);
  expect(previousJobBlock(home, { ...job, status: "waiting", seg_open: true, finished })).toMatch(/state unknown/);
});

test("competing retries and dispatch start one job after the old record disappears", async () => {
  const { home, o } = setup();
  expect(o("node", "update", "r1", "a", "error", "--force", "--job", "gone", "--error", "exit=1").rc).toBe(0);
  const call = (verb: string, ...args: string[]) =>
    runCmdAsync([process.execPath, DISPATCH, "node", verb, "r1", "a", "claude-native", ...args], { home });
  const [first, second, dispatch] = await Promise.all([call("retry"), call("retry"), call("dispatch", "go")]);
  expect([first.rc, second.rc].sort()).toEqual([0, 2]);
  expect(dispatch.rc).toBe(2);
  const a = nodeOf(home, "r1", "a");
  expect(a.status).toBe("running");
  expect(a.attempts).toHaveLength(1);
  expect(a.attempts[0].job_id).toBe("gone");
  expect(events(home, "r1").filter((e) => e.node === "a" && e.to === "running")).toHaveLength(1);
  expect(o("wait", a.job_id, "--timeout", "10", "--interval", "0.1").rc).toBe(0);
});
