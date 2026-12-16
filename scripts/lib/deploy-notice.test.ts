import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { noticeText, runningRuns } from "./deploy-notice";

test("noticeText names the shas, the subjects and asks for a re-read when the skill changed", () => {
  const t = noticeText({ sha: "c8fc7e1aaaa", prev: "4927474bbbb", subjects: ["a (#1)", "b (#2)"], skillChanged: true });
  expect(t).toContain("4927474 -> c8fc7e1");
  expect(t).toContain("a (#1); b (#2)");
  expect(t).toContain("re-read skills/orch/SKILL.md");
});

test("noticeText stays short for many commits and docs-only changes", () => {
  const t = noticeText({ sha: "c8fc7e1", prev: null, subjects: Array.from({ length: 8 }, (_, i) => `s${i}`), skillChanged: false });
  expect(t).toContain("(+3 more)");
  expect(t).not.toContain("re-read");
});

test("runningRuns lists only runs with status running", () => {
  const home = mkdtempSync(join(tmpdir(), "orch-notice-"));
  for (const [id, status] of [["a", "running"], ["b", "done"]]) {
    mkdirSync(join(home, "runs", id), { recursive: true });
    writeFileSync(join(home, "runs", id, "state.json"), JSON.stringify({ status }));
  }
  mkdirSync(join(home, "runs", "junk"), { recursive: true });
  expect(runningRuns(home)).toEqual(["a"]);
  rmSync(home, { recursive: true, force: true });
});
