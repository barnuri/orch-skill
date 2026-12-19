import { test, expect } from "bun:test";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { autoCleanup, orch, seedHome, readJson } from "../helpers";

autoCleanup();

test("run complaint files a labelled finding and a requirement; a plain ask records nothing", () => {
  const home = seedHome();
  const o = orch(home);
  const run = o("run", "start", "Complaint", "--id", "cmp-1").out.trim();

  expect(o("run", "complaint", run, "add a dark mode toggle").out).toContain("not a complaint");
  const ledger = join(home, "runs", run, "requirements.json");
  const reqs = () => (existsSync(ledger) ? readJson<{ requirements: { text: string }[] }>(ledger).requirements : []);
  expect(reqs()).toHaveLength(0);

  const r = o("run", "complaint", run, "you keep ignoring the review comments");
  expect(r.rc).toBe(0);
  expect(r.out).toContain("filed with req add");
  expect(reqs()).toHaveLength(1);
  expect(reqs()[0].text).toBe("you keep ignoring the review comments");
  const lines = readFileSync(join(home, "runs", run, "findings.jsonl"), "utf8").trim().split("\n").map((l: string) => JSON.parse(l));
  expect(lines.at(-1)).toMatchObject({ code: "complaint", label: "missed" });
});

test("run finding --label writes the label and rejects unknown labels", () => {
  const home = seedHome();
  const o = orch(home);
  const run = o("run", "start", "Labels", "--id", "lab-1").out.trim();
  expect(o("run", "finding", run, "T1", "a claim", "--label", "caught").rc).toBe(0);
  expect(o("run", "finding", run, "T1", "a claim", "--label", "bogus").rc).toBe(2);
  const line = readFileSync(join(home, "runs", run, "findings.jsonl"), "utf8").trim();
  expect(JSON.parse(line).label).toBe("caught");
});
