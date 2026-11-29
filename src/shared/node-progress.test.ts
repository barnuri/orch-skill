import { describe, expect, test } from "bun:test";
import { nodeProgress, nodeProgressFromCounts } from "./node-progress";

describe("nodeProgress", () => {
  test("counts done, skipped and covered as finished", () => {
    expect(nodeProgress([
      { status: "done" },
      { status: "skipped" },
      { status: "covered" },
      { status: "running" },
      { status: "waiting" },
      { status: "error" },
    ])).toEqual({ finished: 3, undone: 3, total: 6 });
  });

  test("returns zero counts for no nodes", () => {
    expect(nodeProgress([])).toEqual({ finished: 0, undone: 0, total: 0 });
  });

  test("counts status buckets with the same finished and undone semantics", () => {
    expect(nodeProgressFromCounts({
      waiting: 2,
      running: 1,
      done: 2,
      error: 1,
      skipped: 1,
      stopped: 1,
      covered: 1,
      "blocked-user": 1,
    })).toEqual({ finished: 4, undone: 6, total: 10 });
  });
});
