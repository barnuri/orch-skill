import { test, expect } from "bun:test";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { orch, seedHome, nodeOf, autoCleanup } from "../helpers";
import { handoffMismatch, logTailEvidence } from "../../core/runs/node.ts";
import { nodeComplete } from "../../core/commands/run.ts";
import { findGaps } from "../../core/commands/gaps.ts";
autoCleanup();

const CONTRA = "Full browser check passed on every page.\nBrowser check was not run in this session.\n";

test("handoffMismatch: contradiction flagged, honest handoffs are not", () => {
  expect(handoffMismatch(CONTRA)).toMatch(/not run/);
  expect(handoffMismatch("Full browser check passed.\n")).toBe("");
  expect(handoffMismatch("Browser check not run.\nUnit tests pass.\n")).toBe("");
});

test("nodeComplete: unverified done does not complete; reviewed does not clear it", () => {
  const run = { nodes: [] };
  expect(nodeComplete(run, { status: "done", unverified: true, reviewed: true })).toBe(false);
  expect(nodeComplete(run, { status: "done", unverified: null })).toBe(true);
});

test("mismatch handoff makes the node unverified, fails verify and shows as a gap", async () => {
  const home = seedHome();
  const o = orch(home, { ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0" });
  const R = o("run", "start", "gate").out.trim();
  for (const n of ["m", "ok"]) { o("node", "add", R, n, n); o("node", "update", R, n, "running", "--owner", "coordinator"); }
  writeFileSync(join(o("node", "out", R, "m").out.trim(), "handoff.md"), CONTRA);
  o("node", "result", R, "m", "--verdict", "full", "--summary", "browser verified");
  o("node", "update", R, "m", "done");
  writeFileSync(join(o("node", "out", R, "ok").out.trim(), "handoff.md"), "Unit tests pass.\n");
  o("node", "result", R, "ok", "--verdict", "full", "--summary", "done");
  o("node", "update", R, "ok", "done");
  expect(nodeOf(home, R, "m").unverified).toBe(true);
  expect(nodeOf(home, R, "ok").unverified ?? null).toBeNull();
  o("node", "reviewed", R, "m", "--reason", "read it");
  expect(nodeOf(home, R, "m").unverified).toBe(true);
  expect(o("run", "verify", R).out).toMatch(/\[m\] node m is unverified: .*not run/);
  const gaps = await findGaps(home, R);
  expect(gaps.filter((g) => g.kind === "unverified").map((g) => g.id)).toEqual(["m"]);
});

test("run heal never reports ready-to-verify while an unverified done node exists", async () => {
  const home = seedHome();
  const o = orch(home, { ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0" });
  const R = o("run", "start", "gate2").out.trim();
  o("req", "add", R, "do the thing");
  o("node", "add", R, "m", "m"); o("node", "update", R, "m", "running", "--owner", "coordinator");
  writeFileSync(join(o("node", "out", R, "m").out.trim(), "handoff.md"), CONTRA);
  o("node", "result", R, "m", "--verdict", "full", "--summary", "browser verified");
  o("node", "update", R, "m", "done");
  const { healRun } = await import("../../core/commands/heal.ts");
  process.env.HARNESS_ORCH_HOME = home;
  expect(await healRun(home, R)).not.toBe("ready-to-verify");
});

test("unattended recovery: heal alone creates a gap node for an unverified done node and logs it", async () => {
  const home = seedHome();
  const o = orch(home, { ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0" });
  const R = o("run", "start", "gate3").out.trim();
  o("req", "add", R, "do the thing");
  o("node", "add", R, "m", "m"); o("node", "update", R, "m", "running", "--owner", "coordinator");
  writeFileSync(join(o("node", "out", R, "m").out.trim(), "handoff.md"), CONTRA);
  o("node", "result", R, "m", "--verdict", "full", "--summary", "browser verified");
  o("node", "update", R, "m", "done");
  expect(o("run", "heal", R).out).toContain(`${R}: requirements-open:gap-R1`);
  expect(nodeOf(home, R, "gap-R1")).toBeDefined();
  expect(readFileSync(join(home, "runs", R, "events.jsonl"), "utf8")).toContain("gap-R1");
});

test("logTailEvidence: earlier failed run superseded by final success is no evidence; final failure still is", () => {
  expect(logTailEvidence("wake test: 2 failed\nfix applied\n300 passed, 0 failed\ntypecheck: ok\n")).toBeNull();
  expect(logTailEvidence("typecheck: ok\n3 failed\n")).toMatch(/3 failed/);
  expect(logTailEvidence("10 failed\n")).toMatch(/10 failed/);
});
