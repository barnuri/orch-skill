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

const fx = (body: string) => {
  const f = join(dir, `fx${Math.random()}.test.ts`);
  writeFileSync(f, body);
  return f;
};
test("{per_test_ms} reaches bun test: one slow test times out alone, others pass", () => {
  const f = fx(`import {test} from "bun:test";test("fast",()=>{});test("slow",async()=>{await Bun.sleep(3000)});`);
  const r = run(bf({ profiles: { ci: { suite_wall_s: 20, per_test_s: 1, top_slow: 3 } } }), process.execPath, "test", "--timeout", "{per_test_ms}", f);
  const out = r.stderr.toString();
  expect(r.exitCode).not.toBe(0);
  expect(out).toContain("timed out after 1000ms");
  expect(out).toMatch(/1 pass/);
  expect(out).not.toContain("suite wall time exceeded");
});
test("a passing test with a longer explicit timeout still fails the measured cap", () => {
  const f = fx(`import {test} from "bun:test";test("override",async()=>{await Bun.sleep(300)},5000);`);
  const budget = bf({ profiles: { ci: { ...ok.profiles.ci, per_test_s: 0.1 } } });
  const r = run(budget, process.execPath, "test", "--timeout", "{per_test_ms}", "--parallel=4", "--retry=1", f);
  expect(r.stderr.toString()).toContain("1 pass");
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("FAIL per-test cap exceeded 0.1s: override");
});
test("a successful Bun exit without a timing report fails closed", () => {
  const f = fx(`process.exit(0);`);
  const r = run(bf(ok), process.execPath, "test", f);
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("FAIL missing or invalid Bun timings");
});
test("suite wall limit fails separately when each test is under its cap", () => {
  const f = fx(`import {test} from "bun:test";for(let i=0;i<4;i++)test("t"+i,async()=>{await Bun.sleep(700)});`);
  const r = run(bf({ profiles: { ci: { suite_wall_s: 1, per_test_s: 5, top_slow: 3 } } }), process.execPath, "test", "--timeout", "{per_test_ms}", f);
  expect(r.exitCode).toBe(124);
  expect(r.stderr.toString()).not.toContain("timed out after");
});
test("slow tests are printed from real bun output", () => {
  const f = fx(`import {test} from "bun:test";test("zzslow",async()=>{await Bun.sleep(400)});`);
  const r = run(bf(ok), process.execPath, "test", f);
  expect(r.exitCode).toBe(0);
  expect(r.stderr.toString()).toContain("zzslow");
  expect(r.stderr.toString()).toMatch(/slow \d\.\ds .*zzslow/);
});
