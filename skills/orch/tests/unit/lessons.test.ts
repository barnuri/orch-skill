import { expect, test } from "bun:test";
import { autoCleanup, seedHome, cli, readJson } from "../helpers/index.ts";
import { join } from "node:path";

autoCleanup();

test("lessons add, list, revert and apply preserve evidence", () => {
  const home = seedHome();
  const evidence = JSON.stringify([{ type: "review", id: "pr-42", detail: "Run bun test before opening the PR." }]);
  const added = cli(home, "lessons", "add", "--repo", "barnuri/orch-skill", "--text", "Run the focused tests.", "--evidence", evidence);
  expect(added.rc).toBe(0);
  const lesson = JSON.parse(added.out);
  expect(lesson.status).toBe("applied");
  expect(lesson.evidence).toHaveLength(1);
  expect(cli(home, "lessons", "revert", lesson.id).rc).toBe(0);
  expect(readJson(join(home, "lessons.json")).lessons[0].status).toBe("reverted");
  expect(cli(home, "lessons", "apply", lesson.id).rc).toBe(0);
  const stored = readJson(join(home, "lessons.json")).lessons[0];
  expect(stored.status).toBe("applied");
  expect(stored.evidence).toEqual(lesson.evidence);
});

test("lessons reject malformed evidence and unknown ids", () => {
  const home = seedHome();
  expect(cli(home, "lessons", "add", "--repo", "r", "--text", "t", "--evidence", "{}").rc).toBe(2);
  expect(cli(home, "lessons", "revert", "missing").rc).toBe(2);
});
