import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const S = `${import.meta.dir}/test-limits.ts`;
const dir = mkdtempSync(join(tmpdir(), "tl-"));
const bf = (o: unknown) => {
  const f = join(dir, `b${Math.random()}.json`);
  writeFileSync(f, typeof o === "string" ? o : JSON.stringify(o));
  return f;
};
const run = (f: string, ...cmd: string[]) => Bun.spawnSync([process.execPath, S, "--profile", "ci", "--budgets", f, "--", ...cmd], { stdout: "pipe", stderr: "pipe" });
const ok = { profiles: { ci: { suite_wall_s: 5, per_test_s: 3, top_slow: 2 } } };

test("passes and reports", () => {
  const r = run(bf(ok), "echo", "hi");
  expect(r.exitCode).toBe(0);
  expect(r.stderr.toString()).toContain("wall");
});
test("suite wall violation fails", () => {
  const r = run(bf({ profiles: { ci: { ...ok.profiles.ci, suite_wall_s: 0.5 } } }), "sleep", "3");
  expect(r.exitCode).toBe(124);
});
test("per-test cap is passed to the child", () => {
  const r = run(bf(ok), "sh", "-c", 'test "$ORCH_TEST_PER_TEST_S" = 3');
  expect(r.exitCode).toBe(0);
});
test("per-test violation (child fails on cap) keeps failure code", () => {
  const r = run(bf(ok), "sh", "-c", "exit 7");
  expect(r.exitCode).toBe(7);
});
test("missing/invalid budgets fail", () => {
  expect(run(join(dir, "nope.json"), "true").exitCode).toBe(2);
  expect(run(bf("{bad"), "true").exitCode).toBe(2);
  expect(run(bf({ profiles: {} }), "true").exitCode).toBe(2);
  expect(run(bf({ profiles: { ci: { suite_wall_s: -1, per_test_s: 1, top_slow: 1 } } }), "true").exitCode).toBe(2);
});
