import { test, expect } from "bun:test";
import { waitInfoOf } from "../../core/runs/wait-report.ts";
import { nodeReady } from "../../core/commands/run.ts";

const run = (nodes: any[], edges: [string, string][] = []) => ({ nodes, edges });

test("temp hold exposes reason owner next check and action, and blocks readiness", () => {
  const n = { id: "a", status: "waiting", temp_hold: { kind: "quota", reason: "q", owner: "me", expires_at_ms: 5, next_check_ms: 3 } };
  const r = run([n]);
  expect(waitInfoOf(r, n, 1)).toMatchObject({ kind: "temp_hold:quota", reason: "q", owner: "me", next_check_ms: 3 });
  expect(nodeReady(r, n)).toBe(false);
});
test("legacy hold without temp_hold is reported and not ready", () => {
  const n = { id: "a", status: "waiting", hold: "wait for pr" };
  expect(waitInfoOf(run([n]), n)).toMatchObject({ kind: "legacy_hold", reason: "wait for pr", next_check_ms: null });
  expect(nodeReady(run([n]), n)).toBe(false);
});
test("implicit dependency and gate waits are reported; ready node is null", () => {
  const a = { id: "a", status: "running" }, b = { id: "b", status: "waiting" }, g = { id: "g", status: "waiting", after_all: true }, c = { id: "c", status: "waiting" };
  const r = run([a, b, g, c], [["a", "b"]]);
  expect(waitInfoOf(r, b)?.reason).toBe("waiting on a");
  expect(waitInfoOf(r, g)?.reason).toBe("waiting on a,b,c");
  expect(waitInfoOf(r, c)).toBeNull();
  expect(waitInfoOf(r, a)).toBeNull();
});
