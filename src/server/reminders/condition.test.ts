import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { evaluateCondition } from "./condition";

const dir = mkdtempSync(join(tmpdir(), "cond-"));
const file = join(dir, "d.json");
const NOW = Date.parse("2026-12-18T00:00:00Z");
const age = (older_than: string, path = "g[*].at", f = file) => evaluateCondition({ type: "age", file: f, path, older_than }, NOW);

test("age: newest date decides; old enough fires, too recent skips", async () => {
  writeFileSync(file, JSON.stringify({ g: [{ at: "2026-11-01T00:00:00Z" }, { at: "2026-12-10T00:00:00Z" }, { at: "x" }] }));
  expect((await age("7d")).result).toBe("fired");
  expect((await age("9d")).result).toBe("skipped");
});

test("age: missing file, path or date fires with a note", async () => {
  writeFileSync(file, JSON.stringify({ g: [{ at: "nope" }] }));
  for (const r of [await age("1d", "g[*].at", join(dir, "none.json")), await age("1d", "zz"), await age("1d")]) {
    expect(r.result).toBe("fired");
    expect(r.detail).toStartWith("note:");
  }
});

test("command: exit 0 fires, non-zero skips, timeout and bad cwd are errors", async () => {
  expect((await evaluateCondition({ type: "command", cmd: "true" }, NOW)).result).toBe("fired");
  expect((await evaluateCondition({ type: "command", cmd: "exit 3" }, NOW))).toEqual({ result: "skipped", detail: "exit 3" });
  const t = await evaluateCondition({ type: "command", cmd: "sleep 5", timeout: "1s" }, NOW);
  expect(t.result).toBe("error");
  expect(t.detail).toContain("timeout");
  expect((await evaluateCondition({ type: "command", cmd: "true", cwd: join(dir, "nodir") }, NOW)).result).toBe("error");
});
