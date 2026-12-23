import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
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

const past = () => new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");

function setup(node: Record<string, unknown> = {}, run: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  const repo = tempDir("orch-repo-");
  const o = orch(home);
  o("run", "start", "w", "--id", "w");
  o("node", "add", "w", "a", "a", "--profile", "claude-default");
  o("node", "add", "w", "b", "b", "--profile", "claude-default");
  editJson(join(home, "runs/w/state.json"), (s) => {
    Object.assign(s.nodes.find((x: any) => x.id === "a"), { status: "error", error: "ended early without handoff", prompt: "do it", session: "sess-1", adapter: "claude", next_retry_at: past(), attempts: [], ...node });
    Object.assign(s, { repo, ...run });
  });
  if (Object.keys(settings).length) editJson(join(home, "profiles.json"), (d) => { d.settings = { ...(d.settings ?? {}), ...settings }; });
  return home;
}

async function wake(home: string) {
  const errs: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = (s: string) => (errs.push(String(s)), true);
  try {
    const r = await retryDispatch(home, "w", "a", "", false, "early end, resumed", "msg", false, true, true);
    return { ...r, err: errs.join("") };
  } finally {
    (process.stderr as any).write = orig;
  }
}
const status = (home: string) => runState(home, "w").nodes.find((x: any) => x.id === "a").status;

test("wake resumes an eligible node once", async () => {
  const home = setup();
  const r = await wake(home);
  expect(r.rc).toBe(0);
  expect(status(home)).toBe("running");
});
test("absent next_retry_at defers the wake as transient", async () => {
  const home = setup({ next_retry_at: null });
  const r = await wake(home);
  expect(r.rc).toBe(WAKE_TRANSIENT_RC);
  expect(status(home)).toBe("error");
});
test("max_attempts 1 and exhausted attempts refuse", async () => {
  const h1 = setup({}, {}, { max_attempts: 1 });
  expect((await wake(h1)).rc).toBe(2);
  expect(status(h1)).toBe("error");
  const h2 = setup({ attempts: [{}, {}] }, {}, { max_attempts: 3 });
  expect((await wake(h2)).rc).toBe(2);
});
test("run cap and profile cap, counting a node dispatched in the same tick", async () => {
  const home = setup({}, { max_parallel: 1 });
  editJson(join(home, "runs/w/state.json"), (s) => { Object.assign(s.nodes.find((x: any) => x.id === "b"), { status: "waiting", job_id: "j-b" }); });
  const r = await wake(home);
  expect(r.rc).toBe(WAKE_TRANSIENT_RC);
  expect(status(home)).toBe("error");
  const h2 = setup();
  editJson(join(h2, "runs/w/state.json"), (s) => { Object.assign(s.nodes.find((x: any) => x.id === "b"), { status: "running" }); });
  editJson(join(h2, "profiles.json"), (d) => { d.profiles["claude-default"].max_parallel = 1; });
  expect((await wake(h2)).rc).toBe(WAKE_TRANSIENT_RC);
});
test("freehand without a captured session is refused; no restart without a resumable session", async () => {
  const h1 = setup({ adapter: "freehand", session: null });
  expect((await wake(h1)).rc).toBe(2);
  expect(status(h1)).toBe("error");
  const h2 = setup({ session: null });
  const r = await wake(h2);
  expect(r.rc).toBe(2);
  expect(r.err).toContain("never restarts");
  expect(status(h2)).toBe("error");
});
test("held, needs_user and limit nodes refuse", async () => {
  for (const extra of [{ hold: "x" }, { needs_user: "q" }, { limit_reached: { limit: 1 } }]) {
    const home = setup(extra);
    expect((await wake(home)).rc).toBe(2);
  }
});
test("explicit node retry keeps its semantics: no deadline, max_attempts 1, still works", async () => {
  const home = setup({ next_retry_at: null }, {}, { max_attempts: 1 });
  const r = await retryDispatch(home, "w", "a", "", false, "manual retry", "", false, false, false);
  expect(r.rc).toBe(0);
});

const markB = (home: string) => editJson(join(home, "runs/w/state.json"), (s) => { Object.assign(s.nodes.find((x: any) => x.id === "b"), { status: "error", error: "ended early without handoff", prompt: "do it", session: "sess-2", adapter: "claude", next_retry_at: past(), attempts: [] }); });

test("two concurrent eligible wakes share one slot: exactly one starts", async () => {
  const home = setup({}, { max_parallel: 1 });
  markB(home);
  const go = (id: string) => retryDispatch(home, "w", id, "", false, "early end, resumed", "msg", false, true, true);
  const [ra, rb] = await Promise.all([go("a"), go("b")]);
  expect([ra.rc, rb.rc].sort()).toEqual([0, WAKE_TRANSIENT_RC]);
  const nodes = runState(home, "w").nodes;
  expect(nodes.filter((x: any) => x.job_id).length).toBe(1);
});

test("CLI: held wake lock gives transient 75 without a state change; recovery starts once", async () => {
  const home = setup();
  const holder = Bun.spawn(["sleep", "30"]);
  try {
    mkdirSync(join(home, "locks"), { recursive: true });
    const lockPath = join(home, "locks", "wake-w.pid");
    await Bun.write(lockPath, `${holder.pid}\n`);
    const o = orch(home);
    const t0 = Date.now();
    const r1 = o("node", "retry", "w", "a", "--early-end", "--wake");
    expect(r1.rc).toBe(WAKE_TRANSIENT_RC);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(status(home)).toBe("error");
    holder.kill();
    await holder.exited;
    const r2 = o("node", "retry", "w", "a", "--early-end", "--wake");
    expect(r2.rc).toBe(0);
    expect(status(home)).not.toBe("error");
    const r3 = o("node", "retry", "w", "a", "--early-end", "--wake");
    expect(r3.rc).not.toBe(0);
    expect(runState(home, "w").nodes.find((x: any) => x.id === "a").resumes).toBe(1);
  } finally {
    holder.kill();
  }
});
