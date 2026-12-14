import { describe, expect, test } from "bun:test";
import { durationText, planLayers, splitTimings } from "./split-view";

const sub = (id: string, dependsOn: string[] = []) => ({ id, goal: "goal goal goal", files: [], dependsOn, size: "s" as const });

describe("split view helpers", () => {
  test("independent subtasks share a column, dependants go right", () => {
    const layers = planLayers([sub("a"), sub("b"), sub("c"), sub("d", ["a", "b", "c"])]);
    expect(layers.map((layer) => layer.map((task) => task.id))).toEqual([["a", "b", "c"], ["d"]]);
  });
  test("a dependency the validator added counts", () => {
    const layers = planLayers([sub("a"), sub("b")], [{ subtask: "b", after: "a" }]);
    expect(layers.map((layer) => layer.length)).toEqual([1, 1]);
  });
  test("timings: wall time is shorter than the sequential sum when subtasks overlap", () => {
    const child = (started: string, finished: string, ms: number) => ({ started, finished, duration_ms: ms }) as never;
    const t = splitTimings([child("2026-12-15T10:00:00Z", "2026-12-15T10:01:00Z", 60_000), child("2026-12-15T10:00:00Z", "2026-12-15T10:01:30Z", 90_000)]);
    expect(t).toEqual({ wallMs: 90_000, sequentialMs: 150_000 });
    expect(durationText(90_000)).toBe("1 min 30 s");
  });
});
