import { expect, test } from "bun:test";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasStalePendingTells } from "./goal-loop";

test("F32: an old pending tell triggers a sweep; a fresh or delivered one does not", () => {
  const d = mkdtempSync(join(tmpdir(), "pend-"));
  const now = Date.now();
  expect(hasStalePendingTells(d, now, 60_000)).toBe(false);
  writeFileSync(join(d, "a.json"), JSON.stringify({ status: "pending" }));
  expect(hasStalePendingTells(d, now, 60_000)).toBe(false);
  expect(hasStalePendingTells(d, now + 120_000, 60_000)).toBe(true);
  writeFileSync(join(d, "a.json"), JSON.stringify({ status: "delivered" }));
  utimesSync(join(d, "a.json"), 1, 1);
  expect(hasStalePendingTells(d, now, 60_000)).toBe(false);
});
