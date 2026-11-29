import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** G13: the measured post-deploy savings report exists and its numbers agree with each other. */
const dir = join(import.meta.dir, "../../../docs/evidence/llm-hub-cache-savings");
const sha = "9eae453dadd7c14828aaa12422e41ff3b2fd0f15";

type Window = { user_requests: number; cost_usd: number; usd_per_1k_requests: number; hit_rate: number };
type Report = { cutover_ms: number; hours: number; before: Window; after: Window; saved_usd_per_1k_requests: number; saved_share: number; saved_usd_in_after_window: number };

describe("llm-hub savings report", () => {
  const report = JSON.parse(readFileSync(join(dir, `savings-${sha}.json`), "utf8")) as Report;

  test("covers 24 h before and after the v0.1.115 cutover with traffic on both sides", () => {
    expect(new Date(report.cutover_ms).toISOString()).toBe("2026-11-25T07:00:56.850Z");
    expect(report.hours).toBe(24);
    expect(report.before.user_requests).toBeGreaterThan(0);
    expect(report.after.user_requests).toBeGreaterThan(0);
  });

  test("savings follow from the two windows", () => {
    for (const w of [report.before, report.after]) expect(w.usd_per_1k_requests).toBeCloseTo((w.cost_usd * 1000) / w.user_requests, 6);
    expect(report.saved_usd_per_1k_requests).toBeCloseTo(report.before.usd_per_1k_requests - report.after.usd_per_1k_requests, 6);
    expect(report.saved_share).toBeCloseTo(report.saved_usd_per_1k_requests / report.before.usd_per_1k_requests, 6);
    expect(report.saved_usd_in_after_window).toBeCloseTo((report.saved_usd_per_1k_requests * report.after.user_requests) / 1000, 6);
  });

  test("the markdown table states the same saving", () => {
    const md = readFileSync(join(dir, `savings-${sha}.md`), "utf8");
    expect(md).toContain(`Saved: $${report.saved_usd_per_1k_requests.toFixed(2)} per 1k requests (${(report.saved_share * 100).toFixed(1)}%)`);
  });
});
