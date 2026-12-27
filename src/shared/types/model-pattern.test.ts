import { describe, expect, test } from "bun:test";
import { modelRunsOn } from "./model-pattern";

describe("modelRunsOn", () => {
  const hub = { harnesses: ["opencode"], tags: ["hub"] };

  test("freehand serves every hub model", () => {
    expect(modelRunsOn(hub, "freehand")).toBe(true);
  });

  test("other harnesses need the model to list them", () => {
    expect(modelRunsOn(hub, "claude")).toBe(false);
    expect(modelRunsOn({ harnesses: ["claude"] }, "freehand")).toBe(false);
  });
});
