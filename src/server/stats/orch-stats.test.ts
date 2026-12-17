import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failureCause, orchStats, percentile } from "./orch-stats";
import { startTestServer } from "../test-support/test-server";

const node = (o: Record<string, unknown>) => ({ status: "done", model: "m1", profile: "p1", role: "implementation", started: "2026-12-01T10:00:00Z", finished: "2026-12-01T10:01:00Z", ...o });
function home(): string {
  const h = mkdtempSync(join(tmpdir(), "orch-stats-"));
  mkdirSync(join(h, "runs", "r1"), { recursive: true });
  writeFileSync(join(h, "runs", "r1", "state.json"), JSON.stringify({ nodes: [node({}), node({ finished: "2026-12-01T10:03:00Z" }), node({ status: "error", error: "429 quota", model: "m2" }), node({ status: "running" }), node({ finished: "2025-01-01T00:00:00Z", started: "2025-01-01T00:00:00Z" })] }));
  return h;
}

test("aggregates per model, profile and kind with failure causes", () => {
  const s = orchStats(home(), "2026-01-01T00:00:00Z");
  expect(s.totals).toEqual({ nodes: 3, succeeded: 2, failed: 1 });
  const m1 = s.models.find((r) => r.key === "m1");
  expect(m1?.successRate).toBe(1);
  expect(m1?.attemptMs.median).toBe(60_000);
  expect(s.models.find((r) => r.key === "m2")?.failures).toEqual({ quota: 1 });
  expect(s.harnesses[0]?.key).toBe("p1");
  expect(s.kinds[0]?.key).toBe("implementation");
  expect(orchStats(home(), null).totals.nodes).toBe(4);
});
test("helpers", () => {
  expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
  expect(percentile([], 0.5)).toBeNull();
  expect(failureCause("timed out")).toBe("timeout");
  expect(failureCause(null)).toBe("other");
});
test("GET /api/stats serves it", async () => {
  const server = startTestServer({});
  try {
    const res = await server.api("/api/stats?since=2026-01-01T00:00:00Z");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { totals: unknown }).totals).toBeDefined();
  } finally { await server.stop?.(); }
});
