import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newestMtime } from "../../core/state/timing.ts";

test("newestMtime skips directory symlinks and loops, keeps real files", async () => {
  const d = mkdtempSync(join(tmpdir(), "tm-"));
  const ext = join(d, "ext"); mkdirSync(ext);
  writeFileSync(join(ext, "new"), "x"); // newer than out
  const out = join(d, "out"); mkdirSync(join(out, "sub"), { recursive: true });
  writeFileSync(join(out, "sub", "f"), "x");
  utimesSync(join(out, "sub", "f"), 1000, 1000);
  symlinkSync(ext, join(out, "node_modules"));
  symlinkSync(out, join(out, "sub", "loop"));
  expect(await newestMtime([out])).toBe(1000);
  symlinkSync(join(out, "sub", "f"), join(out, "flink"));
  expect(await newestMtime([out])).toBe(1000);
  expect(await newestMtime([join(d, "none")])).toBeNull();
});
