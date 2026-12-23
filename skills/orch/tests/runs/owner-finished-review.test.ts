import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seedHome, autoCleanup } from "../helpers";
import { applyOwnerState } from "../../core/commands/owners.ts";
import { newCtx, setStatus, applyResult } from "../../core/runs/node.ts";
autoCleanup();

// The run page's "needs review" banner reads `unverified`. A node whose agent already recorded its own result is
// reviewed: the owner stopping later must not flag it again (every run showed the banner before this).
test("owner finished: unverified only when no result was recorded", () => {
  const home = seedHome();
  const job = "job-1";
  mkdirSync(join(home, "jobs", job), { recursive: true });
  const mk = (extra: Record<string, unknown>): any => ({ run_id: "r", nodes: [{ id: "n", label: "n", status: "running", ...extra }], edges: [] });
  const out = join(home, "out-n");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "handoff.md"), "# handoff\nchanged x, tests passed\n");
  const reviewed = mk({ out_dir: out, reviewed: true, result: { verdict: "full", summary: "s", follow_up: "none", at: "x" } });
  applyOwnerState(reviewed, newCtx(home, "r"), "n", "finished", "", job, "test", "2026-11-24T00:00:00Z");
  expect(reviewed.nodes[0].status).toBe("done");
  expect(reviewed.nodes[0].unverified).toBeNull();
  const silent = mk({});
  applyOwnerState(silent, newCtx(home, "r"), "n", "finished", "", job, "test", "2026-11-24T00:00:00Z");
  expect(silent.nodes[0].unverified).toBe(true);
});

// ST-1: a recorded result must not bypass the handoff check when the owner stops.
test("owner finished: result full but no handoff stays unverified", () => {
  const home = seedHome();
  mkdirSync(join(home, "jobs", "job-2"), { recursive: true });
  const out = join(home, "out-missing");
  mkdirSync(out, { recursive: true });
  const run: any = { run_id: "r", nodes: [{ id: "n", label: "n", status: "running", out_dir: out, reviewed: true, result: { verdict: "full", summary: "s", follow_up: "none", at: "x" } }], edges: [] };
  applyOwnerState(run, newCtx(home, "r"), "n", "finished", "", "job-2", "test", "2026-11-24T00:00:00Z");
  expect(run.nodes[0].unverified).toBe(true);
  expect(run.nodes[0].handoff_reason).toBe("handoff.md is missing");
});

// ST-2: a reset to waiting (new attempt) clears result and review, so an old review cannot hide a new failure;
// `node reviewed` is the only writer of reviewed_at, and a result alone leaves it unset.
test("new attempt clears reviewed, reviewed_at and result", () => {
  const home = seedHome();
  const run: any = { run_id: "r", nodes: [{ id: "n", label: "n", status: "error", reviewed: true, reviewed_at: "t", reviewed_reason: "ok", result: { verdict: "full", summary: "s", follow_up: "none", at: "x" } }], edges: [] };
  setStatus(run, "n", "waiting", "", "", "", "", newCtx(home, "r"));
  const n = run.nodes[0];
  expect(n.reviewed).toBeNull();
  expect(n.reviewed_at).toBeNull();
  expect(n.result).toBeNull();
});

test("node result sets reviewed but not reviewed_at", () => {
  const home = seedHome();
  const run: any = { run_id: "r", nodes: [{ id: "n", label: "n", status: "running" }], edges: [] };
  applyResult(run, { id: "n", verdict: "full", summary: "s", followUp: "" } as any, newCtx(home, "r"));
  expect(run.nodes[0].reviewed).toBe(true);
  expect(run.nodes[0].reviewed_at).toBeUndefined();
});
