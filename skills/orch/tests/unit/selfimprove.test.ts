import { describe, expect, test } from "bun:test";
import { checkResultAgainstLog, logTailEvidence } from "../../core/runs/node.ts";
import { selfReview, handoffClaims } from "../../core/runs/self-review.ts";

describe("node end: log tail check", () => {
  test("an error marker in the tail is evidence", () => {
    expect(logTailEvidence("ok\nnpm ERR! ETARGET no matching version\n")).toMatch(/ETARGET/);
    expect(logTailEvidence("ran tests\nExit code 1\n")).toMatch(/Exit code 1/);
  });
  test("a clean log returns no evidence", () => {
    expect(logTailEvidence("all good\n12 pass\n")).toBeNull();
  });
  test("full with an error marker is downgraded to partial with the evidence", () => {
    const n: Record<string, any> = { result: { verdict: "full", summary: "ok", follow_up: "none" } };
    checkResultAgainstLog(n, "x\nError: boom\n", "2026-12-19T00:00:00Z");
    expect(n.result.verdict).toBe("partial");
    expect(n.result.follow_up).toMatch(/log check: Error: boom/);
    expect(n.result.downgraded_from).toBe("full");
  });
  test("full with a clean log stays full; no log stays full", () => {
    const a: Record<string, any> = { result: { verdict: "full", summary: "ok", follow_up: "none" } };
    checkResultAgainstLog(a, "clean\n", "t");
    expect(a.result.verdict).toBe("full");
    const b: Record<string, any> = { result: { verdict: "full", summary: "ok", follow_up: "none" } };
    checkResultAgainstLog(b, null, "t");
    expect(b.result.verdict).toBe("full");
  });
});

describe("run end: handoff self-review", () => {
  test("negated lines are not claims", () => {
    expect(handoffClaims("Tests pass: 12/12\nNot verified on Windows")).toEqual(["Tests pass: 12/12"]);
  });
  test("a passing-tests claim against an error log is a finding; a downgraded node is a finding", () => {
    const f = selfReview(
      [{ id: "a", status: "done", result: { verdict: "partial" }, downgraded_from: "full" }, { id: "b", status: "done" }],
      (id) => (id === "a" ? "Deployed and works." : "All tests pass."),
      (id) => (id === "b" ? "Exit code 1" : null),
    );
    expect(f.map((x) => x.node)).toEqual(["a", "b"]);
  });
});
