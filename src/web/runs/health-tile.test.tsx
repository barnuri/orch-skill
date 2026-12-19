import { afterAll, afterEach, expect, test } from "bun:test";
import { installDom } from "../test/dom";
import { HealthTileView, nodeFindingsSummary } from "./HealthTile";

const uninstall = installDom();
const { cleanup, render, screen } = await import("@testing-library/react");
afterEach(() => cleanup());
afterAll(uninstall);

const findings = [
  { code: "complaint", label: "missed", evidence: ["n1"] },
  { code: "T1", label: "caught", evidence: ["n1", "n2"] },
  { code: "T1", evidence: ["n2"] },
];

test("node summary counts only findings that name the node", () => {
  const s = nodeFindingsSummary("R1", "n1", findings);
  expect(s.total).toBe(2);
  expect(s.by_code.map((c) => c.code).sort()).toEqual(["T1", "complaint"]);
  expect(s.labels).toEqual({ caught: 1, missed: 1, false_positive: 0, unlabelled: 0 });
});

test("the tile renders totals, label counts and top codes", () => {
  render(<HealthTileView label="Run health" summary={nodeFindingsSummary("R1", "n2", findings)} />);
  expect(screen.getByText("2 findings")).toBeTruthy();
  expect(screen.getByText("caught")).toBeTruthy();
  expect(screen.getByText("T1")).toBeTruthy();
});

test("a run with no findings says so", () => {
  render(<HealthTileView label="Run health" summary={nodeFindingsSummary("R1", "none", [])} />);
  expect(screen.getByText("No findings")).toBeTruthy();
});
