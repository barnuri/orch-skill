import { describe, expect, test } from "bun:test";
import { hiddenByHideDone, nodeProgress, nodeProgressFromCounts } from "./node-progress";

describe("nodeProgress", () => {
  test("counts exactly the statuses hidden by Hide done as handled", () => {
    expect(nodeProgress([
      { status: "done" },
      { status: "skipped" },
      { status: "covered" },
      { status: "running" },
      { status: "waiting" },
      { status: "error" },
    ])).toEqual({ handled: 3, needToHandle: 3, total: 6 });
    expect(["done", "skipped", "covered"].filter(hiddenByHideDone)).toHaveLength(3);
  });

  test("returns zero counts for no nodes", () => {
    expect(nodeProgress([])).toEqual({ handled: 0, needToHandle: 0, total: 0 });
  });

  test("counts status buckets with the same handled semantics as nodes", () => {
    expect(nodeProgressFromCounts({
      waiting: 2,
      running: 1,
      done: 2,
      error: 1,
      skipped: 1,
      stopped: 1,
      covered: 1,
      "blocked-user": 1,
    })).toEqual({ handled: 4, needToHandle: 6, total: 10 });
  });
});
