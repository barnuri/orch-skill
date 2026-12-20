import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { complaintFinding, isComplaint } from "../../core/runs/complaint.ts";
import { lessonText, lessonsDue, repeatedCodes } from "../../core/runs/lessons-loop.ts";
import { addLesson, listLessons } from "../../core/lessons.ts";

test("complaint detection: complaints flag, plain asks do not", () => {
  expect(isComplaint("you keep ignoring the review comments")).toBe(true);
  expect(isComplaint("this is stuck since yesterday")).toBe(true);
  expect(isComplaint("add a dark mode toggle to settings")).toBe(false);
  expect(complaintFinding("add a toggle", "2026-01-01T00:00:00Z")).toBeNull();
  expect(complaintFinding("you forgot the tests", "2026-01-01T00:00:00Z")).toMatchObject({ code: "complaint", label: "missed" });
});

test("repeated codes need two or more findings and are sorted", () => {
  const r = repeatedCodes([{ code: "T2", text: "a" }, { code: "T1", text: "b" }, { code: "T2", text: "c" }]);
  expect(r).toEqual([{ code: "T2", count: 2, sample: "a" }]);
});

test("lessons due skips codes already saved for the repo", () => {
  const r = repeatedCodes([{ code: "T2", text: "a" }, { code: "T2", text: "b" }]);
  expect(lessonsDue(r, ["repeat T2: seen 2 times"])).toEqual([]);
  expect(lessonsDue(r, ["retro X"])).toHaveLength(1);
  expect(lessonText(r[0]!)).toContain("repeat T2: seen 2 times");
});

test("addLesson saves a repeat lesson into a temp home", async () => {
  const home = mkdtempSync(join(tmpdir(), "lessons-loop-"));
  try {
    await addLesson(home, { repo: "r1", text: "repeat T2: seen 2 times", evidence: [{ type: "retro", id: "run/T2", detail: "x" }] });
    expect((await listLessons(home, "r1")).map((l) => l.text)).toContain("repeat T2: seen 2 times");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
