import { expect, test } from "bun:test";
import { summariseFindings } from "./findings-route";

test("summary counts findings by code and label, skips bad lines", () => {
  const lines = [
    JSON.stringify({ at: "t", code: "T1", text: "a", evidence: [], label: "caught" }),
    JSON.stringify({ at: "t", code: "T1", text: "b", evidence: [] }),
    JSON.stringify({ at: "t", code: "complaint", text: "c", evidence: [], label: "missed" }),
    "not json",
    "",
  ].join("\n");
  const s = summariseFindings("r1", lines);
  expect(s.total).toBe(3);
  expect(s.by_code).toEqual([{ code: "T1", count: 2 }, { code: "complaint", count: 1 }]);
  expect(s.labels).toEqual({ caught: 1, missed: 1, false_positive: 0, unlabelled: 1 });
});

test("empty findings give zero totals", () => {
  expect(summariseFindings("r1", "")).toEqual({ run: "r1", total: 0, by_code: [], labels: { caught: 0, missed: 0, false_positive: 0, unlabelled: 0 } });
});

test("the node filter counts only findings whose evidence names the node", () => {
  const lines = [
    JSON.stringify({ at: "t", code: "complaint", text: "c", evidence: ["n1"], label: "missed" }),
    JSON.stringify({ at: "t", code: "T1", text: "b", evidence: ["n2"] }),
  ].join("\n");
  const s = summariseFindings("r1", lines, "n1");
  expect(s.total).toBe(1);
  expect(s.by_code).toEqual([{ code: "complaint", count: 1 }]);
});
