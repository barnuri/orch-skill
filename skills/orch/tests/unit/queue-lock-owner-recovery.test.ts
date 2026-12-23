import { expect, test } from "bun:test";
import { utimesSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withQueueLock } from "../../core/delivery/queue.ts";

const mk = (pid?: string) => {
  const h = mkdtempSync(join(tmpdir(), "orch-qlock-"));
  const d = join(h, "delivery", "queue.lock.d");
  mkdirSync(d, { recursive: true });
  if (pid !== undefined) writeFileSync(join(d, "pid"), pid);
  return { h, d };
};
const later = () => Date.now() + 60_000; // simulated age, no sleeping

test("missing pid file after grace is recovered", () => {
  const { h } = mk();
  expect(withQueueLock(h, () => 1, 1000, { now: later })).toBe(1);
});
test("empty pid file after grace is recovered", () => {
  const { h } = mk("");
  expect(withQueueLock(h, () => 2, 1000, { now: later })).toBe(2);
});
test("dead pid is recovered", () => {
  const { h } = mk("2147483646");
  expect(withQueueLock(h, () => 3, 1000)).toBe(3);
});
test("fresh empty lock is not stolen", () => {
  const { h, d } = mk("");
  expect(() => withQueueLock(h, () => 1, 50)).toThrow("queue lock busy");
  expect(existsSync(d)).toBe(true);
});
test("fresh missing pid is not stolen", () => {
  const { h } = mk();
  expect(() => withQueueLock(h, () => 1, 50)).toThrow("queue lock busy");
});
test("live owner is never stolen even when old", () => {
  const { h, d } = mk(String(process.ppid));
  expect(() => withQueueLock(h, () => 1, 50, { now: later })).toThrow("queue lock busy");
  expect(existsSync(d)).toBe(true);
});
test("held takeover mutex blocks a contender; lock stays", () => {
  const { h, d } = mk("");
  mkdirSync(d + ".take");
  const old = new Date(Date.now() - 60_000);
  utimesSync(d, old, old); // lock is old, takeover mutex is fresh
  expect(() => withQueueLock(h, () => 1, 50)).toThrow("queue lock busy");
  expect(existsSync(d)).toBe(true);
});
test("release does not remove another owner's lock", () => {
  const { h, d } = mk();
  withQueueLock(h, () => { writeFileSync(join(d, "pid"), String(process.ppid)); }, 1000, { now: later });
  expect(existsSync(d)).toBe(true);
  expect(readdirSync(join(h, "delivery")).filter((n) => n.endsWith(".take")).length).toBe(0);
});
