import { test, expect } from "bun:test";
import { expandNodeOut, nodeOutPath } from "../../core/runs/node-out.ts";

test("expandNodeOut replaces both variable forms with the absolute out folder", () => {
  expect(expandNodeOut("write handoff.md into $ORCH_NODE_OUT and ${ORCH_NODE_OUT}/x", "/h/runs/r/out/n")).toBe("write handoff.md into /h/runs/r/out/n and /h/runs/r/out/n/x");
});

test("nodeOutPath prefers the node's recorded out_dir, else the run default", () => {
  expect(nodeOutPath("/h", "r", "n", { nodes: [{ id: "n", out_dir: "/custom" }] })).toBe("/custom");
  expect(nodeOutPath("/h", "r", "n", { nodes: [{ id: "n" }] })).toBe("/h/runs/r/out/n");
  expect(nodeOutPath("/h", "r", "n", null)).toBe("/h/runs/r/out/n");
});

test("health nudge body names the absolute out folder", () => {
  const { nudgeBody } = require("../../core/commands/health.ts");
  const b = nudgeBody("/h", "r", { node: "n", text: "Write handoff.md into $ORCH_NODE_OUT, then record the result." }, { nodes: [{ id: "n" }] });
  expect(b).toEqual({ text: "Write handoff.md into /h/runs/r/out/n, then record the result.", delivery: "queue" });
});
