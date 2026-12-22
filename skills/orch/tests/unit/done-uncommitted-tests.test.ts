import { test, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoCleanup, tempDir } from "../helpers";
import { uncommittedTests } from "../../core/runs/node.ts";
autoCleanup();

function repoWithJob() {
  const d = tempDir("unc-");
  const repo = join(d, "repo");
  mkdirSync(repo);
  const sh = (...a: string[]) => Bun.spawnSync(["git", "-c", "user.email=a@b", "-c", "user.name=t", ...a], { cwd: repo });
  sh("init", "-q");
  writeFileSync(join(repo, "a.ts"), "1");
  sh("add", "."); sh("commit", "-qm", "i");
  const job = join(d, "job");
  mkdirSync(job);
  writeFileSync(join(job, "repo"), repo);
  return { repo, job, sh };
}

test("uncommitted test file is reported, source file is not", () => {
  const { repo, job } = repoWithJob();
  writeFileSync(join(repo, "a.ts"), "2");
  expect(uncommittedTests(job)).toEqual([]);
  mkdirSync(join(repo, "tests"));
  writeFileSync(join(repo, "tests", "x.ts"), "t");
  writeFileSync(join(repo, "b.test.ts"), "t");
  expect(uncommittedTests(job).sort()).toEqual(["b.test.ts", "tests/x.ts"]);
});

test("committed tests and a missing repo file give no warning", () => {
  const { repo, job, sh } = repoWithJob();
  writeFileSync(join(repo, "b.test.ts"), "t");
  sh("add", "."); sh("commit", "-qm", "t");
  expect(uncommittedTests(job)).toEqual([]);
  expect(uncommittedTests(join(job, "nope"))).toEqual([]);
});
