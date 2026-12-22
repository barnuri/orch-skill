// One scheduler state function (nodeStateOf / schedulerStates) and node add --prompt / --parallel.
import { test, expect } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { nodeStateOf, schedulerStates } from "../../core/runs/projection.ts";
import { orch, runState, seedHome, autoCleanup } from "../helpers";
autoCleanup();

const n = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, status, ...extra });

test("nodeStateOf names running, ready, queued, needs-prompt, held and blocked-by", () => {
  const run = { nodes: [n("a", "done"), n("b", "waiting", { prompt: "x" }), n("c", "waiting"), n("d", "waiting", { prompt: "x", hold: "why" }), n("e", "waiting", { prompt: "x" }), n("r", "running")], edges: [["a", "b"], ["a", "c"], ["a", "d"], ["r", "e"]] as [string, string][] };
  expect(nodeStateOf(run, run.nodes[5]!).state).toBe("running");
  expect(nodeStateOf(run, run.nodes[1]!).state).toBe("ready");
  expect(nodeStateOf(run, run.nodes[1]!, { slots: 0 }).state).toBe("queued");
  expect(nodeStateOf(run, run.nodes[2]!).state).toBe("needs-prompt");
  expect(nodeStateOf(run, run.nodes[3]!).state).toBe("held");
  expect(nodeStateOf(run, run.nodes[4]!)).toEqual({ state: "blocked", blocked_by: ["r"] });
});

test("schedulerStates hands free slots out in node order", () => {
  const run = { nodes: [n("a", "waiting", { prompt: "x" }), n("b", "waiting", { prompt: "x" })], edges: [] };
  const s = schedulerStates(run, 1);
  expect(s.get("a")!.state).toBe("ready");
  expect(s.get("b")!.state).toBe("queued");
});

test("node add needs --after or --parallel, and --prompt stores the prompt", () => {
  const home = seedHome();
  const o = orch(home);
  const strict = (...a: string[]) => o.env({ ORCH_NODE_ADD_LENIENT: "0" }, ...a);
  expect(o("run", "start", "T", "--id", "r1").rc).toBe(0);
  expect(strict("node", "add", "r1", "a", "A").rc).toBe(0);
  const bad = strict("node", "add", "r1", "b", "B");
  expect(bad.rc).toBe(2);
  expect(bad.err).toMatch(/--after.*--parallel/);
  expect(strict("node", "add", "r1", "b", "B", "--parallel", "--prompt", "do b").rc).toBe(0);
  const f = join(home, "p.md");
  writeFileSync(f, "from file");
  expect(strict("node", "add", "r1", "c", "C", "--after", "a", "--prompt", `@${f}`).rc).toBe(0);
  const nodes = runState(home, "r1").nodes;
  expect(nodes.find((x: any) => x.id === "b").prompt).toBe("do b");
  expect(nodes.find((x: any) => x.id === "c").prompt).toBe("from file");
});
