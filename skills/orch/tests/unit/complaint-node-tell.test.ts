import { test, expect } from "bun:test";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { autoCleanup, orch, seedHome, readJson } from "../helpers";

autoCleanup();

test("a user message via node tell runs run complaint in code: finding and requirement", () => {
  const home = seedHome();
  const o = orch(home);
  const run = o("run", "start", "Tell intake", "--id", "tell-1").out.trim();
  o("node", "add", run, "n1", "do a thing");
  const r = o("node", "tell", run, "n1", "you keep ignoring the review comments", "--from", "user");
  expect(r.rc).toBe(0);
  const ledger = join(home, "runs", run, "requirements.json");
  expect(existsSync(ledger)).toBe(true);
  expect(readJson<{ requirements: { text: string }[] }>(ledger).requirements[0]?.text).toBe("you keep ignoring the review comments");
  const findings = readFileSync(join(home, "runs", run, "findings.jsonl"), "utf8").trim().split("\n").map((l: string) => JSON.parse(l));
  expect(findings.at(-1)).toMatchObject({ code: "complaint", label: "missed" });
});

test("a plain user message via node tell records no complaint", () => {
  const home = seedHome();
  const o = orch(home);
  const run = o("run", "start", "Tell plain", "--id", "tell-2").out.trim();
  o("node", "add", run, "n1", "do a thing");
  o("node", "tell", run, "n1", "please add a dark mode toggle", "--from", "user");
  expect(existsSync(join(home, "runs", run, "findings.jsonl"))).toBe(false);
});
