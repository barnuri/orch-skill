import { test, expect } from "bun:test";
import { downgradedVerifierProblems, reqProblems } from "../../core/commands/req.ts";
import { logTailEvidence } from "../../core/runs/node.ts";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const down = { verdict: "partial", follow_up: "log check: x", downgraded_from: "full" };
const req = (o: any = {}) => ({ id: "R8", status: "done", verifier: "v", ...o }) as any;
const node = (result: any) => [{ id: "v", result }];

test("done requirement with downgraded verifier is unresolved", () => {
  const p = downgradedVerifierProblems("r", [req()], node(down));
  expect(p).toHaveLength(1);
  expect(p[0]!.msg).toContain("R8");
});
test("explicit override, legacy (no verifier), plain partial, and handled follow-up stay clean", () => {
  expect(downgradedVerifierProblems("r", [req({ forced: "human ok" })], node(down))).toEqual([]);
  expect(downgradedVerifierProblems("r", [req({ verifier: undefined })], node(down))).toEqual([]);
  expect(downgradedVerifierProblems("r", [req()], node({ verdict: "partial", follow_up: "none" }))).toEqual([]);
  expect(downgradedVerifierProblems("r", [req()], node({ verdict: "full", summary: "s" }))).toEqual([]);
  expect(downgradedVerifierProblems("r", [req({ status: "open" })], node(down))).toEqual([]);
});
const R8_TAIL = [
  "running 4 tests",
  "test sandbox::guard_failed_closed ... ok",
  "test sandbox::error_path_failed ... ok",
  "test sandbox::retry_failed_twice ... ignored",
  "test sandbox::mount_ok ... ok",
  "test result: ok. 3 passed; 0 failed; 1 ignored; 0 measured",
  "<redacted>: integration tail complete",
].join("\n");
test("redacted R8 tail (passing names containing 'failed') is not an error marker", () => {
  expect(logTailEvidence(R8_TAIL)).toBeNull();
});
test("lone Rust 'test x ... FAILED' is detected", () => {
  expect(logTailEvidence("running 1 test\ntest a::b ... FAILED")).toContain("FAILED");
});
test("reqProblems through an isolated ledger: downgraded, forced, legacy", async () => {
  const home = mkdtempSync(join(tmpdir(), "orch-req-"));
  try {
    mkdirSync(join(home, "runs", "r"), { recursive: true });
    const t = "2026-01-01T00:00:00Z";
    const mk = (id: string, o: any = {}) => ({ id, text: id, status: "done", nodes: [], created: t, updated: t, ...o });
    writeFileSync(join(home, "runs", "r", "requirements.json"), JSON.stringify({ requirements: [mk("R1", { verifier: "v" }), mk("R2", { verifier: "v", forced: "ok" }), mk("R3")] }));
    const run: any = { nodes: [{ id: "v", status: "done", result: down }] };
    const p = await reqProblems(home, "r", run);
    expect(p).toHaveLength(1);
    expect(p[0]!.msg).toContain("R1");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
