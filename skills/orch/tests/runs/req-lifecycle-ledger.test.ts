import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { bindImplementerRepo, makeEligibleRepo, reqQueueEntries } from "../helpers/req-ledger-fixture";
import { autoCleanup, orch, seedHome, readJson, editJson } from "../helpers";

autoCleanup();

function setup() {
  const home = seedHome();
  const o = orch(home);
  const run = o("run", "start", "Ledger", "--id", "led-1").out.trim();
  o("node", "add", run, "impl", "Implement", "--profile", "claude-default");
  o("node", "update", run, "impl", "running", "--force");
  mkdirSync(join(home, "runs", run, "out", "impl"), { recursive: true });
  writeFileSync(join(home, "runs", run, "out", "impl", "handoff.md"), "# done\n");
  o("node", "result", run, "impl", "--verdict", "full", "--summary", "built", "--follow-up", "none");
  o("node", "update", run, "impl", "done");
  o("req", "add", run, "Make it fast", "--id", "R1", "--node", "impl");
  const repo = makeEligibleRepo();
  bindImplementerRepo(home, run, "impl", repo);
  o("req", "evidence", run, "R1", "--note", "built", "--test", "bun test feature");
  o("req", "status", run, "R1", "implemented");
  const ledger = () => readJson(join(home, "runs", run, "requirements.json")).requirements[0];
  const nodes = () => readJson(join(home, "runs", run, "state.json")).nodes as any[];
  const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, ...a]).stdout.toString().trim();
  // "delivered" carries real target evidence: a disposable bare fake origin holds the fixture HEAD on its branch, so origin/<branch> contains it.
  const origin = join(home, "fake-origin.git");
  Bun.spawnSync(["git", "init", "-q", "--bare", origin]);
  git("remote", "add", "origin", origin);
  git("push", "-q", "origin", "HEAD:refs/heads/" + git("rev-parse", "--abbrev-ref", "HEAD"));
  git("fetch", "-q", "origin");
  const queue = (state: string) => { mkdirSync(join(home, "delivery"), { recursive: true }); writeFileSync(join(home, "delivery", "queue.json"), JSON.stringify({ version: 1, entries: { [`${run}/impl`]: { run, node: "impl", state, repo, target_branch: git("rev-parse", "--abbrev-ref", "HEAD"), published_head: git("rev-parse", "HEAD"), touched: ["README.md"] } } })); };
  return { home, repo, o, run, ledger, nodes, queue };
}

test("F29: a queued change gets no verifier node; after it lands exactly one is created", () => {
  const { o, run, ledger, nodes, queue } = setup();
  queue("queued");
  for (let i = 0; i < 3; i++) expect(o("req", "verify", run, "R1", "--profile", "local-llm-fast").rc).toBe(3);
  expect(nodes().filter((n) => n.id.startsWith("verify-R1")).length).toBe(0);
  expect(ledger().status).toBe("implemented");
  queue("delivered");
  o("req", "verify", run, "R1", "--profile", "local-llm-fast");
  expect(nodes().filter((n) => n.id.startsWith("verify-R1")).length).toBe(1);
});

test("F29: autopilot reports the requirement active while its change is queued", () => {
  const { o, run, nodes, queue } = setup();
  queue("grouped");
  o("run", "set", run, "idle_autopilot", "true");
  const r = o("run", "autopilot", run);
  expect(r.all).toMatch(/class R1 active: awaiting publication/);
  expect(nodes().length).toBe(1);
});

test("F33: a failed launch is nonzero, leaves no orphan waiting verifier state, and retry makes one node", () => {
  const { o, run, ledger, nodes } = setup();
  const a = o("req", "verify", run, "R1", "--profile", "local-llm-fast");
  const b = o("req", "verify", run, "R1", "--profile", "local-llm-fast");
  for (const r of [a, b]) if (r.rc !== 0) { expect(r.rc).toBe(1); expect(ledger().status).toBe("implemented"); }
  expect(nodes().filter((n) => n.id.startsWith("verify-R1")).length).toBe(1);
});

test("F39: a pass before the verifier finishes is provisional; a downgraded verifier never closes or queues", () => {
  const { home, o, run, ledger } = setup();
  o("node", "add", run, "v1", "Verifier", "--profile", "local-llm-fast");
  o("req", "status", run, "R1", "verifying", "--verifier", "v1");
  expect(o("req", "verdict", run, "R1", "pass", "--node", "v1").rc).toBe(0);
  expect(ledger().status).toBe("verifying");
  o("node", "update", run, "v1", "running", "--force");
  o("node", "result", run, "v1", "--verdict", "full", "--summary", "ok", "--follow-up", "none");
  o("node", "update", run, "v1", "done");
  editJson(join(home, "runs", run, "state.json"), (s) => { const v = s.nodes.find((n: any) => n.id === "v1"); v.result.downgraded_from = "full"; v.result.verdict = "partial"; });
  expect(o("req", "verdict", run, "R1", "pass", "--node", "v1").rc).toBe(0);
  expect(ledger().status).toBe("verifying");
  expect(reqQueueEntries(home).length).toBe(0);
  expect(JSON.stringify(ledger())).not.toMatch(/delivery queued/);
});

import { runCmdAsync, DISPATCH } from "../helpers";
const par = (home: string, n: number, ...a: string[]) => Promise.all(Array.from({ length: n }, () => runCmdAsync([process.execPath, DISPATCH, ...a], { home })));

test("race: concurrent verify yields one verifier node; no lock nesting deadlock", async () => {
  const { home, run, ledger, nodes } = setup();
  const rs = await par(home, 4, "req", "verify", run, "R1", "--profile", "local-llm-fast");
  expect(nodes().filter((n) => n.id.startsWith("verify-R1")).length).toBe(1);
  expect(rs.every((r) => [0, 1, 2, 3].includes(r.rc))).toBe(true);
  expect(["implemented", "verifying"]).toContain(ledger().status);
});

test("race: concurrent verdict pass on a finished verifier queues delivery at most once; unverified never closes", async () => {
  const { home, o, run, ledger } = setup();
  o("node", "add", run, "v1", "Verifier", "--profile", "local-llm-fast");
  o("req", "status", run, "R1", "verifying", "--verifier", "v1");
  // verifier not finished: concurrent passes stay provisional
  await par(home, 3, "req", "verdict", run, "R1", "pass", "--node", "v1");
  expect(ledger().status).toBe("verifying");
  o("node", "update", run, "v1", "running", "--force");
  o("node", "result", run, "v1", "--verdict", "full", "--summary", "ok", "--follow-up", "none");
  o("node", "update", run, "v1", "done");
  await par(home, 4, "req", "verdict", run, "R1", "pass", "--node", "v1");
  expect(ledger().status).toBe("done");
  expect((JSON.stringify(ledger()).match(/delivery queued/g) ?? []).length).toBe(1);
  expect(JSON.stringify(ledger())).not.toMatch(/delivery not queued/);
  const q = reqQueueEntries(home);
  expect(q.length).toBe(1);
  expect(q[0].state).toBe("queued");
  expect(q[0].files).toEqual(["feature.ts"]);
});

import { fakeBin } from "../helpers";
test("F33: a failed launch then a successful retry (fake profile binary) leaves one verifier node, status verifying, rc 0", () => {
  const { home, run, ledger, nodes } = setup();
  const counter = join(home, "claude-calls");
  // First launch fails (unknown profile, rc 1); the retry starts the fake claude profile binary and succeeds.
  const bin = fakeBin({ claude: `echo x >> "${counter}"\nexit 0` });
  const first = orch(home, { ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0" })("req", "verify", run, "R1", "--profile", "no-such-profile");
  expect(first.rc).toBe(1); // launch failed: the dispatch rejects an unknown profile
  expect(ledger().status).toBe("implemented");
  expect(JSON.stringify(ledger())).toMatch(/verifier launch failed/);
  const base = { ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0" };
  const good = orch(home, { ...base, PATH: `${bin}:${process.env.PATH}` });
  const second = good("req", "verify", run, "R1", "--profile", "claude-haiku");
  expect(second.rc).toBe(0);
  expect(second.out).toMatch(/R1 verifying by verify-R1/);
  expect(ledger().status).toBe("verifying");
  expect(nodes().filter((n) => n.id.startsWith("verify-R1")).length).toBe(1);
});
