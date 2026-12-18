import { expect, test } from "bun:test";
import { join } from "node:path";
import { orch, seedHome, readJson, autoCleanup } from "../helpers";
autoCleanup();

const idOf = (out: string): string => JSON.parse(out.trim().split("\n").pop()!).id;

test("remind --if-age and --if-cmd store a condition; bad input is refused", () => {
  const home = seedHome();
  const o = orch(home);
  const a = o("remind", "in 2 hours", "post", "--if-age", "/tmp/x.json:links.g[*].at", "7d", "--json");
  expect(a.rc).toBe(0);
  const s = readJson(join(home, "schedules", idOf(a.out), "schedule.json"));
  expect(s.condition).toEqual({ type: "age", file: "/tmp/x.json", path: "links.g[*].at", older_than: "7d" });
  const c = o("remind", "in 2 hours", "post", "--if-cmd", "test -f /tmp/x", "--if-cwd", "/tmp", "--json");
  expect(c.rc).toBe(0);
  expect(readJson(join(home, "schedules", idOf(c.out), "schedule.json")).condition).toEqual({ type: "command", cmd: "test -f /tmp/x", cwd: "/tmp" });
  expect(o("remind", "in 2 hours", "p", "--if-age", "nocolon", "7d").rc).toBe(2);
  expect(o("remind", "in 2 hours", "p", "--if-age", "f:a", "soon").rc).toBe(2);
  expect(o("remind", "in 2 hours", "p", "--if-cwd", "/tmp").rc).toBe(2);
});

test("schedule fired --check records last_check and a skipped run", () => {
  const home = seedHome();
  const o = orch(home);
  const r = o("remind", "in 2 hours", "post", "--if-cmd", "false", "--json");
  const id = idOf(r.out);
  expect(o("schedule", "fired", id, "--check", "skipped", "--detail", "exit 1").rc).toBe(0);
  const s = readJson(join(home, "schedules", id, "schedule.json"));
  expect(s.last_check).toMatchObject({ result: "skipped", detail: "exit 1" });
  expect(s.runs[0].status).toBe("skipped");
});
