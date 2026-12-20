import { expect, test } from "bun:test";
import { detectionSection, renderDetectionMd } from "../../core/runs/detection.ts";

const f = (code: string, at: string, label?: string) => ({ at, code, text: "x", evidence: [], ...(label ? { label } : {}) });

test("counts findings per code and labels, and flags repeated classes", () => {
  const d = detectionSection(
    [f("T1", "2026-01-01T10:00:00Z", "caught"), f("T1", "2026-01-01T10:05:00Z", "false_positive"), f("T4", "2026-01-01T10:30:00Z")],
    "2026-01-01T11:00:00Z",
    ["T1"],
  );
  expect(d.total).toBe(3);
  expect(d.by_code).toEqual([{ code: "T1", count: 2 }, { code: "T4", count: 1 }]);
  expect(d.labels).toEqual({ caught: 1, missed: 0, false_positive: 1, unlabelled: 1 });
  expect(d.latency_secs).toBe(3600);
  expect(d.repeated).toEqual([{ code: "T1", count: 2, lesson: true }]);
});

test("empty store gives n/a latency and no repeats", () => {
  const d = detectionSection([], "2026-01-01T11:00:00Z", []);
  expect(d.latency_secs).toBeNull();
  expect(renderDetectionMd(d).join("\n")).toContain("Repeated finding classes: none");
});

test("a repeated class without a saved lesson is flagged as due", () => {
  const d = detectionSection([f("T2", "2026-01-01T10:00:00Z"), f("T2", "2026-01-01T10:01:00Z")], null, []);
  expect(renderDetectionMd(d).join("\n")).toContain("Repeated T2 x2: lesson due, no lesson saved");
});
