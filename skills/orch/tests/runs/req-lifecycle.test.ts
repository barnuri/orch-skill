import { test, expect } from "bun:test";
import { delimiter, join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { autoCleanup, cleanEnv, fakeBin, nodeOf, orch, readJson, readText, seedHome, waitUntil } from "../helpers";
import { pidAlive } from "../../core/state/proc.ts";
import { reapUnder } from "../lib/reap.ts";

autoCleanup();

function setup(env: Record<string, string> = {}) {
  const home = seedHome();
  const o = orch(home, env);
  const run = o("run", "start", "Lifecycle", "--id", "life-1").out.trim();
  o("node", "add", run, "impl", "Implement", "--profile", "claude-default");
  o("node", "add", run, "other", "Other implementer", "--profile", "local-llm-fast");
  o("node", "add", run, "v1", "Verifier", "--profile", "local-llm-fast");
  o("node", "update", run, "impl", "running", "--force");
  mkdirSync(join(home, "runs", run, "out", "impl"), { recursive: true });
  writeFileSync(join(home, "runs", run, "out", "impl", "handoff.md"), "# done\n");
  o("node", "result", run, "impl", "--verdict", "full", "--summary", "built", "--follow-up", "none");
  o("node", "update", run, "impl", "done");
  o("req", "add", run, "Make it fast", "--id", "R1", "--node", "impl");
  const ledger = () => readJson(join(home, "runs", run, "requirements.json")).requirements[0];
  return { home, o, run, ledger };
}

async function drainGap(home: string, run: string, id: string): Promise<void> {
  const job: string = nodeOf(home, run, id)?.job_id;
  expect(job).toBeTruthy();
  const dir = join(home, "jobs", job);
  expect(readText(join(dir, "node")).trim()).toBe(`${run}/${id}`);
  const pid = readText(join(dir, "pid")).trim();
  expect(Number(pid)).toBeGreaterThan(0);
  expect(await waitUntil(() => !pidAlive(pid), 30)).toBe(true);
  expect(readText(join(dir, "exit_code")).trim()).toBe("0");
  expect(readText(join(dir, "log"))).toContain(`offline gap ${id}`);
}

async function withGaps(ids: string[], check: (fixture: ReturnType<typeof setup>) => void | Promise<void>): Promise<void> {
  // Keep the gap unfinished through concurrent advances. Release it even if an assertion fails.
  const bin = fakeBin({ claude: `#!/usr/bin/env bun
    import { join } from "node:path";
    const release = Bun.file(join(process.env.HARNESS_ORCH_HOME, "release"));
    const deadline = Date.now() + 30_000;
    while (!(await release.exists())) {
      if (Date.now() >= deadline) { process.exit(1); }
      await Bun.sleep(25);
    }
    console.log("offline gap " + process.env.ORCH_NODE_ID);
  ` });
  const env = {
    PATH: [bin, process.env.PATH].join(delimiter), ORCH_BIN_DIRS: bin, ORCH_WORKER_RUNTIME: "local",
    ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0", ORCH_LOAD_GATE: "0", OTEL_SDK_DISABLED: "true",
  };
  const fixture = setup(env);
  const { home, run, o } = fixture;
  expect(o("run", "set", run, "builder_profile", "claude-default").rc).toBe(0);
  const previous = process.env;
  try {
    process.env = cleanEnv({ ...env, HARNESS_ORCH_HOME: home });
    await check(fixture);
  } finally {
    process.env = previous;
    try {
      writeFileSync(join(home, "release"), "");
      const results = await Promise.allSettled(ids.map(id => drainGap(home, run, id)));
      const failed = results.find(result => result.status === "rejected");
      if (failed) { throw failed.reason; }
    } finally {
      reapUnder(home);
    }
  }
}

test("a requirement moves open -> implemented -> verifying -> done, and the implementer cannot verify it", () => {
  const { o, run, ledger } = setup();
  expect(ledger().status).toBe("open");
  expect(o("req", "status", run, "R1", "implemented").rc).toBe(2); // no evidence yet
  o("req", "evidence", run, "R1", "--note", "bench 2x faster");
  expect(o("req", "status", run, "R1", "implemented").rc).toBe(0);
  expect(ledger().implemented_by).toEqual(["impl"]);
  expect(o("req", "status", run, "R1", "done").rc).toBe(2); // done needs a verifier
  const self = o("req", "status", run, "R1", "verifying", "--verifier", "impl");
  expect(self.rc).toBe(2);
  expect(self.all).toMatch(/implemented R1/);
  expect(o("req", "status", run, "R1", "verifying", "--verifier", "v1").rc).toBe(0);
  expect(ledger().verifier).toBe("v1");
  // A different node and profile: its verdict closes the requirement, and it is not a forced close.
  expect(o("req", "verdict", run, "R1", "pass", "--node", "impl").rc).toBe(2);
  // F39: a pass before the verifier node finishes is provisional.
  expect(o("req", "verdict", run, "R1", "pass", "--node", "v1", "--note", "ran the bench").rc).toBe(0);
  expect(ledger().status).toBe("verifying");
  o("node", "update", run, "v1", "running", "--force");
  o("node", "result", run, "v1", "--verdict", "full", "--summary", "ok", "--follow-up", "none");
  o("node", "update", run, "v1", "done");
  expect(o("req", "verdict", run, "R1", "pass", "--node", "v1", "--note", "ran the bench").rc).toBe(0);
  expect(ledger().status).toBe("done");
  expect(ledger().forced ?? null).toBeNull();
});

test("a verifier with the implementer's profile is refused", () => {
  const { o, run } = setup();
  o("node", "add", run, "same", "Same profile", "--profile", "claude-default");
  o("req", "evidence", run, "R1", "--note", "x");
  o("req", "status", run, "R1", "implemented");
  const r = o("req", "status", run, "R1", "verifying", "--verifier", "same");
  expect(r.rc).toBe(2);
  expect(r.all).toMatch(/profile claude-default/);
});

test("a failing verdict reopens the requirement and creates one gap node per gap", () =>
  withGaps(["gap-R1-1", "gap-R1-2"], ({ o, run, ledger }) => {
    o("req", "evidence", run, "R1", "--note", "x");
    o("req", "status", run, "R1", "implemented");
    o("req", "status", run, "R1", "verifying", "--verifier", "v1");
    const r = o("req", "verdict", run, "R1", "fail", "--node", "v1", "--gap", "no loader on the run page", "--gap", "covered is not purple");
    expect(r.rc).toBe(0);
    expect(ledger().status).toBe("in_progress");
    expect(ledger().nodes).toEqual(expect.arrayContaining(["impl", "gap-R1-1", "gap-R1-2"]));
  }));

test("a person can close it with --force and a reason, and it is recorded", () => {
  const { o, run, ledger } = setup();
  expect(o("req", "status", run, "R1", "done", "--force").rc).toBe(2);
  expect(o("req", "status", run, "R1", "done", "--force", "--reason", "checked by hand").rc).toBe(0);
  expect(ledger().forced).toBe("checked by hand");
});

test("legacy names still work: not, partly, handled", () => {
  const { o, run, ledger } = setup();
  expect(o("req", "status", run, "R1", "partly").rc).toBe(0);
  expect(ledger().status).toBe("in_progress");
  expect(o("req", "status", run, "R1", "not").rc).toBe(0);
  expect(ledger().status).toBe("open");
});

test("a second verify round gets a fresh verifier node, not the finished one", () => {
  const { home, o, run, ledger } = setup();
  o("req", "evidence", run, "R1", "--note", "built");
  o("req", "status", run, "R1", "implemented");
  o("node", "add", run, "verify-R1", "old verifier", "--profile", "local-llm-fast");
  o("node", "update", run, "verify-R1", "done", "--force");
  const v = o("req", "verify", run, "R1", "--profile", "local-llm-fast");
  // F33: the offline launch fails; that is a nonzero retryable result naming the fresh node, and the requirement returns to implemented.
  expect(v.rc).toBe(1);
  expect(v.all).toMatch(/verify-R1-2/);
  expect(ledger().status).toBe("implemented");
  void home;
}, 30_000);

test("req add --repo is listed, and gap nodes dispatch in that repo, not the run's", () =>
  withGaps(["gap-R1-1"], ({ home, o, run, ledger }) => {
    const other = join(home, "other-repo");
    mkdirSync(other, { recursive: true });
    expect(o("req", "add", run, "Other repo work", "--id", "R2", "--node", "impl", "--repo", other).rc).toBe(0);
    expect(o("req", "list", run).out).toContain(other);
    expect(o("req", "set-repo", run, "R1", other).rc).toBe(0);
    expect(ledger().repo).toBe(other);
    o("req", "evidence", run, "R1", "--note", "x");
    o("req", "status", run, "R1", "implemented");
    o("req", "status", run, "R1", "verifying", "--verifier", "v1");
    o("req", "verdict", run, "R1", "fail", "--node", "v1", "--gap", "missing piece");
    const gap = readJson(join(home, "runs", run, "state.json")).nodes.find((n: any) => n.id === "gap-R1-1");
    expect(gap.repo).toBe(other);
  }));

import { verifierFenced, implementationFingerprint } from "../../core/commands/req-flow.ts";

test("R55: fence matches only the unchanged implementation", () => {
  const nodes: any[] = [{ id: "a", status: "done", finished_at: "t1", result: { verdict: "full" } }];
  const r: any = { nodes: ["a"], evidence: [{ note: "verify-fence " + implementationFingerprint(nodes, { nodes: ["a"] }) }] };
  expect(verifierFenced(nodes, r)).toBe(true);
  expect(verifierFenced([{ ...nodes[0], finished_at: "t2" }], r)).toBe(false); // restart-safe: pure ledger data; new work differs
  expect(verifierFenced(nodes, { ...r, nodes: ["a", "gap-1"] })).toBe(false);
  expect(verifierFenced(nodes, { nodes: ["a"], evidence: [] })).toBe(false);
});

test("R55 R47: partial verdict, repeated advance and concurrent advance create no second verifier; new work re-enables", () =>
  withGaps(["gap-R1-1"], async ({ home, o, run, ledger }) => {
    const { advanceRequirements } = await import("../../core/commands/req-flow.ts");
    o("req", "evidence", run, "R1", "--note", "x");
    o("req", "status", run, "R1", "implemented");
    o("req", "status", run, "R1", "verifying", "--verifier", "v1");
    o("node", "update", run, "v1", "running", "--force");
    o("node", "result", run, "v1", "--verdict", "partial", "--summary", "p", "--follow-up", "none");
    o("node", "update", run, "v1", "done");
    await advanceRequirements(home, run);
    expect(ledger().status).toBe("in_progress");
    const count = () => readJson(join(home, "runs", run, "state.json")).nodes.filter((n: any) => /^verify-R1/.test(n.id)).length;
    const before = count();
    // gap node unfinished, then restart-like repeated and concurrent passes
    await Promise.all([advanceRequirements(home, run), advanceRequirements(home, run), advanceRequirements(home, run)]);
    expect(count()).toBe(before);
    expect(ledger().status).toBe("in_progress");
    expect(ledger().evidence.some((e: any) => String(e.note).startsWith("verify-fence "))).toBe(true);
  }));

test("R55 F3: concurrent first advances on a failed verifier create one gap node with its ordering", () =>
  withGaps(["gap-R1-1"], async ({ home, o, run, ledger }) => {
    const { advanceRequirements } = await import("../../core/commands/req-flow.ts");
    o("req", "evidence", run, "R1", "--note", "x");
    o("req", "status", run, "R1", "implemented");
    o("req", "status", run, "R1", "verifying", "--verifier", "v1");
    o("node", "update", run, "v1", "running", "--force");
    o("node", "result", run, "v1", "--verdict", "partial", "--summary", "p", "--follow-up", "none");
    o("node", "update", run, "v1", "done");
    await Promise.all([advanceRequirements(home, run), advanceRequirements(home, run)]);
    const state = readJson(join(home, "runs", run, "state.json"));
    expect(state.nodes.filter((n: any) => n.id.startsWith("gap-R1")).map((n: any) => n.id)).toEqual(["gap-R1-1"]);
    expect(state.edges).toContainEqual(["impl", "gap-R1-1"]);
    expect(ledger().status).toBe("in_progress");
  }));
