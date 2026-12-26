import { test, expect } from "bun:test";
import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { orch, seedHome, runState, nodeOf, events, autoCleanup } from "../helpers";
autoCleanup();

test("carry a run", () => {
  const home = seedHome(), o = orch(home);
  const R = o("run", "start", "carry demo").out.trim();
  o("node", "add", R, "a", "Finished"); o("node", "add", R, "b", "Running", "--after", "a", "--profile", "claude-default");
  o("node", "add", R, "c", "Waiting on b", "--after", "b"); o("node", "add", R, "d", "Independent");
  o("node", "add", R, "e", "Failed"); o("node", "add", R, "f", "Skipped on purpose");
  o("node", "update", R, "a", "running"); o("node", "update", R, "a", "done");
  o("node", "update", R, "b", "running", "--job", "job-123", "--force");
  o("node", "update", R, "e", "running"); o("node", "update", R, "e", "error", "--error", "boom");
  o("node", "update", R, "f", "skipped");
  const outB = o("node", "out", R, "b").out.trim();
  writeFileSync(join(outB, "handoff.md"), "partial\n");
  const beforeB = nodeOf(home, R, "b");
  expect(beforeB.state_epoch).toBe("2.1");
  const rr = o("run", "carry", R);
  expect(rr.rc).toBe(0);
  const N = rr.out.trim();
  expect(N).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
  const s = runState(home, N);
  expect(s.nodes.map((n: any) => n.id).join(" ")).toBe("b c d e");
  expect(nodeOf(home, N, "b").status).toBe("running");
  expect(s.node_serial).toBe(4);
  expect(s.nodes.map((n: { state_epoch: string }) => n.state_epoch)).toStrictEqual(["1.0", "2.0", "3.0", "4.0"]);
  expect(nodeOf(home, N, "b")).toStrictEqual({ ...beforeB, out_dir: outB, state_epoch: "1.0" });
  expect(nodeOf(home, N, "b").job_id).toBe("job-123");
  expect([nodeOf(home, N, "e").status, nodeOf(home, N, "e").error]).toEqual(["error", "boom"]);
  expect(nodeOf(home, N, "c").status).toBe("waiting");
  expect(s.edges.map((e: string[]) => e.join(">")).join(",")).toBe("b>c");
  expect(s.edges.some((e: string[]) => e[0] === "a")).toBe(false);
  expect(s.continued_from).toBe(R);
  const old = runState(home, R);
  expect(old.continued_to).toBe(N);
  expect(nodeOf(home, R, "a").status).toBe("done");
  expect(nodeOf(home, R, "b").error).toBe(`moved to run ${N}`);
  expect(old.status).toBe("done");
  expect(old.node_serial).toBe(6);
  expect(old.finished).toBeString();
  expect(nodeOf(home, R, "b")).toStrictEqual({
    ...beforeB, state_epoch: "2.2", status: "skipped", finished: old.finished,
    error: `moved to run ${N}`, skip_reason: `moved to run ${N}`,
  });
  expect(readFileSync(join(outB, "handoff.md"), "utf8").trim()).toBe("partial");
  expect(o("node", "out", N, "b").out.trim()).toBe(outB);
  expect(o("node", "out", N, "d").out.trim()).toMatch(new RegExp(`/runs/${N}/out/d$`));
  expect(o("run", "sync", N).all).toMatch(/^b\s+error$/m);
  expect(o("node", "add", N, "g", "Follow-on").rc).toBe(0);
  expect(nodeOf(home, N, "g").state_epoch).toBe("5.0");
  let r = o("run", "carry", R);
  expect(r.rc).toBe(0); expect(r.all).toMatch(/nothing to carry/);
  expect(o("run", "carry", "no-such-run").rc).toBe(2);
  expect(o("run", "carry").rc).toBe(2);
  expect(o("run", "carry", N, "--nope").rc).toBe(2);
  const R2 = o("run", "start", "keep open demo").out.trim(); o("node", "add", R2, "x", "waiting");
  const waiting = nodeOf(home, R2, "x");
  expect(waiting.state_epoch).toBe("1.0");
  const N2 = o("run", "carry", R2, "--keep-open", "--title", "renamed").out.trim();
  expect(runState(home, R2).status).toBe("running");
  expect(runState(home, N2).title).toBe("renamed");
  expect(nodeOf(home, N2, "x")).toStrictEqual({ ...waiting, state_epoch: "1.0" });
  const movedSource = nodeOf(home, R2, "x");
  expect(movedSource.state_epoch).toBe("1.1");
  expect(movedSource.status).toBe("skipped");
  const late = o("node", "update", R2, "x", "running", "--expected-state", "1.0:waiting:0:");
  expect(late.rc).toBe(2);
  expect(late.err).toContain("stale automatic recovery");
  expect(nodeOf(home, R2, "x")).toStrictEqual(movedSource);
  expect(nodeOf(home, N2, "x")).toStrictEqual(waiting);
  const R3 = o("run", "start", "keep skipped demo").out.trim(); o("node", "add", R3, "y", "skipped one"); o("node", "update", R3, "y", "skipped");
  const N3 = o("run", "carry", R3, "--keep-skipped").out.trim();
  expect(runState(home, N3).nodes.map((n: any) => n.id).join(",")).toBe("y");
});

test("carry preserves attempts but starts a local retry chain even when the serial matches", () => {
  const home = seedHome(), o = orch(home);
  const source = o("run", "start", "Retry history").out.trim();
  expect(o("node", "add", source, "x", "Work").rc).toBe(0);
  expect(o("node", "update", source, "x", "error", "--error", "first").rc).toBe(0);
  expect(o("node", "retry", source, "x", "--no-dispatch").rc).toBe(0);
  expect(o("node", "update", source, "x", "error", "--error", "second").rc).toBe(0);
  expect(o("node", "update", source, "x", "error", "--error", "second").rc).toBe(0);
  const before = nodeOf(home, source, "x");
  expect(before.state_epoch).toBe("1.4");
  expect(before.retry_rescheduled_from).toBe("1.3");
  expect(before.attempt_count).toBe(1);
  expect(before.attempts[0].error).toBe("first");

  const carry = o("run", "carry", source, "--keep-open");
  expect(carry.rc).toBe(0);
  const destination = carry.out.trim();
  const moved = nodeOf(home, destination, "x");
  expect(moved).toStrictEqual({ ...before, state_epoch: "1.0" });
  const skipped = nodeOf(home, source, "x");
  expect(skipped).toStrictEqual({
    ...before, state_epoch: "1.5", status: "skipped",
    error: `moved to run ${destination}`, skip_reason: `moved to run ${destination}`,
  });

  const history = events(home, destination);
  const stale = o("node", "update", destination, "x", "waiting", "--expected-state", "1.4:error:1:");
  expect(stale.rc).toBe(2);
  expect(stale.err).toContain("stale automatic recovery");
  const retry = o("node", "retry", destination, "x", "--auto", "--expected-attempt", "1",
    "--expected-status", "error", "--expected-state", "1.4:error:1:");
  expect(retry.rc).toBe(2);
  expect(retry.err).toContain("stale automatic retry");
  expect(nodeOf(home, destination, "x")).toStrictEqual(moved);
  expect(events(home, destination)).toStrictEqual(history);
  expect(o("node", "update", destination, "x", "error", "--error", "second", "--expected-state", "1.0:error:1:").rc).toBe(0);
  const rescheduled = nodeOf(home, destination, "x");
  expect(rescheduled.state_epoch).toBe("1.1");
  expect(rescheduled.retry_rescheduled_from).toBe("1.0");
  expect(rescheduled.attempts).toStrictEqual(before.attempts);
  expect(nodeOf(home, source, "x")).toStrictEqual(skipped);
});

test("carry on fixtures", () => {
  const home = seedHome(), o = orch(home);
  const fixture = (id: string, nodes: any[], edges: any[]) => {
    mkdirSync(join(home, "runs", id), { recursive: true });
    writeFileSync(join(home, "runs", id, "state.json"), JSON.stringify({ run_id: id, title: "Old", started: "2026-01-01T00:00:00Z", finished: null, status: "running", nodes, edges }));
  };
  expect(o("run", "carry").rc).toBe(2);
  expect(o("run", "carry", "r1", "--bogus").rc).toBe(2);
  expect(o("run", "carry", "nope").rc).toBe(2);
  fixture("fin", [{ id: "a", status: "done" }, { id: "s", status: "skipped" }], []);
  const before = readdirSync(join(home, "runs")).join(",");
  let r = o("run", "carry", "fin");
  expect(r.rc).toBe(0); expect(r.all).toMatch(/nothing to carry: all 2 node/);
  expect(readdirSync(join(home, "runs")).join(",")).toBe(before);
  fixture("r1", [{ id: "a", status: "done" }, { id: "b", status: "running", job_id: "j1" }, { id: "c", status: "waiting" }], [["a", "b"], ["b", "c"]]);
  mkdirSync(join(home, "runs/r1/out/b"), { recursive: true });
  r = o("run", "carry", "r1", "--id", "r2", "--title", "Next");
  expect(r.rc).toBe(0); expect(r.out.trim()).toBe("r2");
  const n = runState(home, "r2");
  expect(`${n.title} ${n.nodes.map((x: any) => x.id).join(",")} ${JSON.stringify(n.edges)} ${n.continued_from}`).toBe('Next b,c [["b","c"]] r1');
  const b = n.nodes.find((x: any) => x.id === "b");
  expect([b.job_id, b.out_dir]).toEqual(["j1", join(home, "runs/r1/out/b")]);
  expect(n.nodes.find((x: any) => x.id === "c").out_dir ?? null).toBeNull();
  const old = runState(home, "r1");
  expect(`${old.status} ${old.continued_to} ${old.nodes.map((x: any) => x.status).join(",")}`).toBe("done r2 done,skipped,skipped");
});
