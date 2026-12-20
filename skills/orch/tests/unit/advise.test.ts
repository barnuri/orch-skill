import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { orch, seedHome, editJson, readText, autoCleanup } from "../helpers";
import { advisorSettingsFrom, advisorStats, callUsd, parseVerdict, reviewPrompt, ADVISOR_INPUT_CHARS, ADVISOR_MODEL_DEFAULT } from "../../core/commands/advise.ts";
autoCleanup();

test("advisor settings default to E18 off on Opus with a capped output", () => {
  expect(advisorSettingsFrom({})).toEqual({ enabled: false, model: ADVISOR_MODEL_DEFAULT, coordinatorModel: "llm-hub/copilot/claude-sonnet-5-5", maxOutput: 600 });
  expect(advisorSettingsFrom({ settings: { advisor: { enabled: true, model: "x", max_output_tokens: 300 } } })).toMatchObject({ enabled: true, model: "x", maxOutput: 300 });
});

test("parseVerdict reads ACCEPT and REDO with its reason", () => {
  expect(parseVerdict("ACCEPT\nfine")).toEqual({ verdict: "accept", reason: "" });
  expect(parseVerdict("**REDO**: tests missing")).toEqual({ verdict: "redo", reason: "tests missing" });
  expect(parseVerdict("maybe").verdict).toBe("unknown");
});

test("review prompt cuts a long handoff", () => {
  expect(reviewPrompt("g", "x".repeat(ADVISOR_INPUT_CHARS + 500)).length).toBeLessThan(ADVISOR_INPUT_CHARS + 1000);
});

test("callUsd prefers the hub cost, else prices the tokens", () => {
  expect(callUsd({ cost: 0.5 }, null)).toBe(0.5);
  expect(callUsd({ prompt_tokens: 1_000_000, completion_tokens: 100_000 }, { input_usd_per_1m: 4, output_usd_per_1m: 20 })).toBe(6);
  expect(callUsd({ prompt_tokens: 10 }, null)).toBeNull();
});

test("advisorStats compares full share, retries and cost per done node by mode", () => {
  const done = (verdict: string, attempts: number, usd: number) => ({ status: "done", result: { verdict }, attempts: Array(attempts).fill({}), cost: { usd } });
  const [on, off] = advisorStats([
    { mode: "on", nodes: [done("full", 0, 1), done("partial", 1, 1)], calls: [{ usd: 0.5 }, { usd: 0.5 }] },
    { mode: "off", nodes: [done("full", 2, 2)], calls: [] },
  ]);
  expect(on).toMatchObject({ runs: 1, done_nodes: 2, full_share: 0.5, retries_per_done: 0.5, advisor_calls: 2, advisor_usd: 1, usd_per_done: 1.5 });
  expect(off).toMatchObject({ runs: 1, done_nodes: 1, full_share: 1, retries_per_done: 2, advisor_calls: 0, usd_per_done: 2 });
});

test("advise is a no-op with E18 off, and records calls and mode with E18 on", () => {
  const home = seedHome(), o = orch(home, { ORCH_ADVISOR_FAKE: "REDO: no tests" });
  const R = o("run", "start", "advisor test").out.trim().split("\n").pop()!;
  expect(o("node", "add", R, "a", "do a").rc).toBe(0);
  expect(o("advise", "review", R, "a").out).toContain("advisor off");
  expect(readText(join(home, "runs", R, "advisor.jsonl"))).toBe("");
  editJson(join(home, "profiles.json"), (d) => { d.settings.advisor = { enabled: true }; });
  const out = join(home, "runs", R, "out", "a");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "handoff.md"), "did a\n");
  expect(o("advise", "review", R, "a").out).toContain("REDO: no tests");
  expect(o("advise", "plan", R).rc).toBe(0);
  const calls = readText(join(home, "runs", R, "advisor.jsonl")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  expect(calls.map((c) => [c.kind, c.node, c.verdict])).toEqual([["review", "a", "redo"], ["plan", null, null]]);
  expect(JSON.parse(readText(join(home, "runs", R, "advisor-mode.json"))).e18).toBe("on");
  const stats = JSON.parse(o("stats", "advisor", "--json").out);
  expect(stats.find((r: any) => r.mode === "on")).toMatchObject({ runs: 1, advisor_calls: 2 });
});

test("orchestrator start with E18 on uses the advisor coordinator model and tells it to consult", () => {
  const home = seedHome(), o = orch(home);
  const R = o("run", "start", "e18 start").out.trim().split("\n").pop()!;
  editJson(join(home, "profiles.json"), (d) => { d.settings.advisor = { enabled: true }; });
  const r = o("orchestrator", "start", R, "--dry-run");
  expect(r.rc).toBe(0);
  const argv = JSON.parse(r.out);
  expect(argv[3]).toBe("llm-hub/copilot/claude-sonnet-5-5");
  expect(argv[4]).toContain("advise review");
  const setModel = (id: string) => o("settings", "set", "advisor.coordinator_model", id);
  expect(setModel("invalid").rc).toBe(2);
  expect(setModel("llm-hub/example/custom").rc).toBe(0);
  expect(JSON.parse(o("orchestrator", "start", R, "--dry-run").out)[3]).toBe("llm-hub/example/custom");
  expect(setModel("default").rc).toBe(0);
  expect(o("orchestrator", "start", R, "--dry-run").out).toBe(r.out);
});

test("advisor start and rotation require explicit permission for the large window", () => {
  const home = seedHome(), o = orch(home);
  const run = o("run", "start", "advisor window").out.trim();
  const file = join(home, "profiles.json");
  const model = "llm-hub/copilot/claude-sonnet-5-5[1m]";
  editJson(file, (d) => { d.settings.advisor = { enabled: true, coordinator_model: model }; });
  expect(o("orchestrator", "start", run, "--dry-run").rc).toBe(2);
  const rotate = () => o("orchestrator", "rotate", run, "--tokens", "200000", "--dry-run");
  expect(rotate().err).toContain("no handoff written");
  editJson(file, (d) => { d.settings.coordinator_allow_1m = true; });
  expect(JSON.parse(o("orchestrator", "start", run, "--dry-run").out)[3]).toBe(model);
  expect(rotate().out).toContain(model);
});
