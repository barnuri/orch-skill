import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { autoCleanup, seedHome, cli, orch, readJson } from "../helpers/index.ts";
import { buildRetro, parseEvents, parseRolloutLines, renderRetroMd } from "../../core/runs/retro.ts";

autoCleanup();

const NOW = "2026-01-01T12:00:00Z";
const node = (id: string, o: Record<string, unknown>) => ({ id, label: id, status: "done", profile: "p-a", result: null, cost: null, ...o });
const state = {
  run_id: "r1", status: "running", started: "2026-01-01T10:00:00Z", finished: "2026-01-01T11:00:00Z", repo: "/repo/x",
  edges: [["a", "b"]],
  pauses: [],
  nodes: [
    node("a", { created: "2026-01-01T10:00:00Z", started: "2026-01-01T10:01:00Z", finished: "2026-01-01T10:11:00Z", cost: { usd: 1.5, input_tokens: 100, output_tokens: 50 } }),
    node("b", { created: "2026-01-01T10:00:00Z", started: "2026-01-01T10:11:00Z", finished: "2026-01-01T10:31:00Z", result: { verdict: "partial" }, cost: { usd: 0.5, input_tokens: 10, output_tokens: 5 } }),
    node("c", { created: "2026-01-01T10:00:00Z", started: "2026-01-01T10:50:00Z", finished: "2026-01-01T11:00:00Z", profile: "p-c" }),
    node("verify-R1", { created: "2026-01-01T10:11:00Z", started: "2026-01-01T10:11:00Z", finished: "2026-01-01T10:12:00Z", result: { verdict: "fail" } }),
    node("verify-R1-2", { created: "2026-01-01T10:52:00Z", started: "2026-01-01T10:52:00Z", finished: "2026-01-01T10:55:00Z", profile: "p-v", result: { verdict: "pass" } }),
  ],
};
const ev = (at: string, kind: string, nodeId: string | null, to: string | null, note: string | null = null, by = "cli") => JSON.stringify({ at: `2026-01-01T${at}Z`, kind, node: nodeId, from: null, to, note, by });
const events = [
  ev("10:00:00", "add", "a", "waiting"), ev("10:00:00", "add", "b", "waiting"), ev("10:00:00", "add", "c", "waiting"),
  ev("10:01:00", "status", "a", "running"), ev("10:11:00", "status", "a", "done"),
  ev("10:11:00", "status", "b", "running"), ev("10:31:00", "status", "b", "done"),
  ev("10:32:00", "ask", "c", null, "need the key name"),
  ev("10:45:00", "status", "c", "running"), ev("10:45:30", "status", "c", "error", "exit=1"),
  ev("10:46:00", "retry", "c", "waiting"),
  ev("10:50:00", "status", "c", "running"), ev("11:00:00", "status", "c", "done"),
  ev("10:20:00", "note", "b", null, "reaped: finished but alive: handoff recorded", "watchdog"),
].join("\n") + "\n";
const reqs = [
  { id: "R1", text: "a and b", status: "done", nodes: ["a", "b"], created: "2026-01-01T10:00:00Z", updated: "2026-01-01T10:55:00Z" },
  { id: "R2", text: "c", status: "waived", nodes: ["c"], created: "2026-01-01T10:00:00Z", updated: "2026-01-01T11:00:00Z" },
];

test("retro: timeline, idle with causes, waste, quality, cost and findings from a fixed clock", () => {
  const d = buildRetro({ state, events: parseEvents(events), requirements: reqs, now: NOW });
  expect(d.timeline.wall_secs).toBe(3600);
  expect(d.timeline.first_node_secs).toBe(60);
  expect(d.timeline.critical_path).toEqual({ nodes: ["a", "b"], secs: 1800 });
  expect(d.timeline.requirements_done).toEqual([{ id: "R1", secs: 3300 }]);
  // 10:31-10:45 (ask open: waiting-input) and 10:45:30-10:50 (no next round queued).
  expect(d.idle.intervals.map((x) => [x.from, x.secs, x.cause])).toEqual([
    ["2026-01-01T10:31:00Z", 840, "waiting-input"],
    ["2026-01-01T10:45:30Z", 270, "no-next-round-queued"],
  ]);
  expect(d.idle.total_secs).toBe(1110);
  expect(d.idle.pct_of_wall).toBe(30.8);
  expect(d.waste.quick_deaths).toEqual([{ node: "c", profile: "p-c", secs: 30, line: 10 }]);
  expect(d.waste.retried).toEqual([{ node: "c", retries: 1 }]);
  expect(d.waste.verifier_refusals).toEqual([{ node: "verify-R1", requirement: "R1", profile: "p-a", same_profile: true }]);
  expect(d.waste.false_alarms).toEqual([14]);
  expect(d.waste.wait_secs.input).toBe(840);
  expect(d.quality.requirements[0]).toEqual({ id: "R1", status: "done", first_verify: "fail", rounds: 2 });
  expect(d.quality.first_pass_rate).toBe(0);
  expect(d.quality.rework_rate).toBe(1);
  expect(d.quality.waived).toEqual(["R2"]);
  expect(d.cost.total_usd).toBe(2);
  expect(d.cost.requirements.find((r) => r.id === "R1")).toEqual({ id: "R1", usd: 2, tokens: 165 });
  expect(d.findings.map((f) => f.code)).toEqual(["T5", "T1", "T4", "T6"]);
  expect(d.findings.find((f) => f.code === "T6")!.evidence.nodes).toEqual(["verify-R1"]);
});

test("retro: rollout queue entries not yet rolled out explain an idle gap", () => {
  const d = buildRetro({
    state, events: parseEvents(events), requirements: reqs, now: NOW,
    rolloutQueue: parseRolloutLines("- 2026-01-01T10:44:00Z merged X; needs rollout\n"),
  });
  expect(d.idle.intervals[1]!.cause).toBe("rollout-queue-unrolled");
});

test("retro: markdown has every section and appends the writer's next-run section", () => {
  const d = buildRetro({ state, events: parseEvents(events), requirements: reqs, now: NOW });
  const md = renderRetroMd(d, "- T1: queue the next round early");
  for (const h of ["## Timeline", "## Idle", "## Waste", "## Quality", "## Cost", "## Findings", "## What to change next run"]) expect(md).toContain(h);
  expect(renderRetroMd(d, null)).not.toContain("What to change next run");
});

function seedRun(home: string): string {
  const dir = join(home, "runs", "r1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  writeFileSync(join(dir, "events.jsonl"), events);
  writeFileSync(join(dir, "requirements.json"), JSON.stringify({ requirements: reqs }));
  return dir;
}

test("run retro writes retro.json and retro.md and prints json", () => {
  const home = seedHome();
  const dir = seedRun(home);
  const r = cli(home, "run", "retro", "r1", "--json");
  expect(r.rc).toBe(0);
  expect(JSON.parse(r.out).idle.total_secs).toBe(1110);
  expect(readJson(join(dir, "retro.json")).run_id).toBe("r1");
  expect(readFileSync(join(dir, "retro.md"), "utf8")).toContain("# Retro: r1");
  expect(cli(home, "run", "retro", "r1", "--bogus").rc).toBe(2);
  expect(cli(home, "run", "retro", "nope").rc).toBe(2);
});

test("run finish writes the retro and saves the top 3 fixes as lessons; run start prints them", () => {
  const home = seedHome();
  const dir = seedRun(home);
  const f = orch(home, { ORCH_RETRO_WRITER: "0" })("run", "finish", "r1", "--force", "--reason", "test", "--no-gate");
  expect(f.rc).toBe(0);
  expect(existsSync(join(dir, "retro.json"))).toBe(true);
  const lessons = readJson(join(home, "lessons.json")).lessons;
  expect(lessons).toHaveLength(3);
  expect(lessons[0].repo).toBe("/repo/x");
  expect(lessons[0].text).toMatch(/^retro T5: /);
});

// Replay of the agent-sandbox-2 misattributions (control-loop-audit) plus true positives.
const rstate = (extra: any[] = []) => ({ ...state, finished: "2026-01-01T20:00:00Z", nodes: [node("x", { created: "2026-01-01T10:00:00Z", started: "2026-01-01T10:00:00Z", finished: "2026-01-01T10:10:00Z", status: "done" }), node("y", { created: "2026-01-01T10:00:00Z", status: "waiting" }), ...extra] });
const rreq = [{ id: "R1", text: "t", status: "open", nodes: ["x", "y"], created: "2026-01-01T10:00:00Z", updated: "2026-01-01T10:00:00Z" }];
const gap = (evs: string[]) => buildRetro({ state: rstate(), events: parseEvents([ev("10:00:00", "add", "x", "waiting"), ev("10:00:00", "status", "x", "running"), ev("10:10:00", "status", "x", "done"), ...evs].join("\n") + "\n"), requirements: rreq, now: "2026-01-01T20:00:00Z" }).idle.intervals[0]!.cause;

test("retro cause: watchdog held then silence is held-no-action, not supervisor-dead", () => {
  expect(gap([ev("10:10:30", "note", null, null, "watchdog held not finished: requirements open R1", "watchdog")])).toBe("held-no-action");
});
test("retro cause: supervisor-dead only with shutdown-pause and no boot-resume", () => {
  expect(gap([ev("10:11:00", "note", null, null, "paused", "shutdown-pause")])).toBe("supervisor-dead");
  expect(gap([ev("10:11:00", "note", null, null, "paused", "shutdown-pause"), ev("10:20:00", "note", null, null, "resumed", "boot-resume")])).not.toBe("supervisor-dead");
});
test("retro cause: a quota word in a note is unknown; a quota status is waiting-quota", () => {
  expect(gap([ev("10:30:00", "note", null, null, "goal mentions quota", "cli")])).toBe("unknown");
  expect(gap([ev("10:30:00", "status", "y", "waiting-quota")])).toBe("waiting-quota");
});
test("retro cause: long gap with no proof is unknown", () => {
  expect(gap([])).toBe("unknown");
});
test("retro: false alarms need a reap note, partial count is per unique node", () => {
  const evs = [ev("10:20:00", "note", null, null, "watchdog requirements-waiting: R1 item 6 finished but alive", "watchdog"), ev("10:21:00", "note", "x", null, "auto-reap: finished but alive, idle 5 min", "watchdog")];
  const st = rstate([node("p", { result: { verdict: "partial" } }), node("q", {})]);
  const rq = [{ ...rreq[0], nodes: ["p", "q"] }, { ...rreq[0], id: "R2", nodes: ["p", "q"] }];
  const d = buildRetro({ state: st, events: parseEvents(evs.join("\n") + "\n"), requirements: rq, now: "2026-01-01T20:00:00Z" });
  expect(d.waste.false_alarms).toEqual([2]);
  expect(d.waste.partial_second_round).toEqual(["p"]);
});

test("retro: cost backfilled from usage.models, nodes with no usage listed as unknown", () => {
  const d = buildRetro({ state: { started: "2026-01-01T10:00:00Z", nodes: [node("u", { usage: { models: [{ usd: 0.25 }, { usd: 0.25 }] } }), node("z", { usage: {} })] }, events: [], requirements: [], now: NOW }) as any;
  expect(d.cost.nodes.find((c: any) => c.node === "u").usd).toBe(0.5);
  expect(d.cost.unknown_nodes).toEqual(["z"]);
});

test("retro.md Cost renders top per-node cost lines", () => {
  const d = buildRetro({ state: { started: "2026-01-01T10:00:00Z", nodes: [node("a", { cost: { usd: 1.5 } }), node("b", { cost: { usd: 0.25 } })] }, events: [], requirements: [], now: NOW }) as any;
  const md = renderRetroMd(d, null);
  expect(md).toContain("| a | $1.50 |");
  expect(md.indexOf("| a |")).toBeLessThan(md.indexOf("| b |"));
});

test("retro: cost falls back to the job usage file", () => {
  const n = node("j", { job_usage: { session_usage: { cost_usd: 0.186, input_tokens: 300, output_tokens: 20 } } });
  const d = buildRetro({ state: { started: "2026-01-01T10:00:00Z", nodes: [n] }, events: [], requirements: [], now: NOW }) as any;
  expect(d.cost.nodes.find((c: any) => c.node === "j")).toEqual({ node: "j", usd: 0.186, tokens: 320 });
  expect(d.cost.unknown_nodes).toEqual([]);
});

test("retro: top-level job usage and full node cost table", () => {
  const nodes = Array.from({ length: 12 }, (_, i) => node(`n${i}`, i === 0 ? { job_usage: { usd: 1.3, input_tokens: 5, output_tokens: 2, cache_read_tokens: 3 } } : { usage: { usd: 0.01 } }));
  nodes.push(node("zz", {}));
  const d = buildRetro({ state: { started: "2026-01-01T10:00:00Z", nodes }, events: [], requirements: [], now: NOW }) as any;
  expect(d.cost.nodes.find((c: any) => c.node === "n0")).toEqual({ node: "n0", usd: 1.3, tokens: 10 });
  const md = renderRetroMd(d);
  for (let i = 0; i < 12; i++) expect(md).toContain(`| n${i} |`);
  expect(md).toContain("| zz | unknown | unknown |");
});
