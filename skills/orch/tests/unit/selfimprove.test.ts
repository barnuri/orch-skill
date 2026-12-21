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

describe("log check false positives", () => {
  const review = (log: string) => selfReview([{ id: "a", status: "done" }], () => "Tests pass", () => log);
  test("both checks ignore zero failures, quoted status values and a successful rerun", () => {
    for (const log of ["10 passed, 0 failed", `type Status = 'done' | 'failed' | "failed"`, "2 failed\n10 passed, 0 failed"]) {
      expect(logTailEvidence(log)).toBeNull();
      expect(review(log)).toHaveLength(0);
    }
  });
  test("both checks keep nonzero failures and independent exit errors", () => {
    for (const log of ["0 failed\n10 failed", `status: "failed"\n2 failed`, "Exit code 1\n10 passed, 0 failed"]) {
      expect(logTailEvidence(log)).not.toBeNull();
      expect(review(log)).toHaveLength(1);
    }
  });
  test("ignores 0 failed and passing test names", () => {
    expect(logTailEvidence("17 passed, 0 failed\n")).toBeNull();
    expect(logTailEvidence("(pass) marks run failed when node errors\n✓ handles failed job\n")).toBeNull();
  });
  test("parser regressions: a failed.map source line and wake-proof 10 passed 0 failed are not evidence", () => {
    expect(logTailEvidence(`src/web/lib/focus-target.ts:30:    return { nodeIds: failed.map((node) => node.id), primary: (latest ?? failed[0]!).id, reason: "failed" };\n`)).toBeNull();
    expect(logTailEvidence("10 passed 0 failed, exit 0\n")).toBeNull();
    expect(logTailEvidence("node-end-wake 3/3; 10 passed 0 failed, exit 0. precommit-smoke exit 0\n")).toBeNull();
  });
  test("keeps genuine failures", () => {
    expect(logTailEvidence("3 passed, 2 failed\n")).toMatch(/2 failed/);
    expect(logTailEvidence("(fail) foo\n")).toMatch(/fail/);
    expect(logTailEvidence("Exit code 2\n")).toMatch(/Exit code 2/);
  });
  test("evidence scope: a success only clears the same gate", () => {
    expect(logTailEvidence("3 passed, 2 failed\ntypecheck: ok\n")).toMatch(/2 failed/);
    expect(logTailEvidence("build failed\n12 passed, 0 failed\n")).toMatch(/build failed/);
    expect(logTailEvidence("2 failed\nbuild failed\ntypecheck: ok\nprecommit-smoke: ok\n")).toMatch(/build failed/);
    expect(logTailEvidence("3 passed, 2 failed\n5 passed, 0 failed\ntypecheck: ok\n")).toBeNull();
    expect(logTailEvidence("typecheck failed\ntypecheck: ok\n")).toBeNull();
    expect(logTailEvidence("\u001b[31m2 failed\u001b[0m\n\u001b[32mtypecheck: ok\u001b[0m\n")).toMatch(/2 failed/);
    expect(logTailEvidence("\u001b[31m2 failed\u001b[0m\n\u001b[32m0 failed\u001b[0m\n")).toBeNull();
  });
});

describe("log check: cargo pass lines", () => {
  const { logTailEvidence } = require("../../core/runs/node.ts");
  const ok = "- `cargo test --lib availability`: 10 passed, 0 failed.";
  test("passing cargo tests with failed/Error: in a test name are not evidence", () => {
    expect(logTailEvidence(`test a::request failed_retry ... ok\ntest b::tests failed ... ok\ntest c::Error: x ... ok\ntest result: ok. 10 passed; 0 failed\n${ok}`)).toBeNull();
  });
  test("real errors stay detected, also mixed with passing lines", () => {
    expect(logTailEvidence(`test a::x ... ok\nError: boom\n${ok}`)).toBe("Error: boom");
    expect(logTailEvidence(`test a::x ... FAILED\ntest result: FAILED. 9 passed; 1 failed\n`)).toContain("1 failed");
    expect(logTailEvidence(`${ok}\nExit code 1`)).toBe("Exit code 1");
  });
});
