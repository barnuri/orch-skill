import { expect, test } from "bun:test";
import { afterArgs } from "../../core/commands/req-flow.ts";

const run = { nodes: [{ id: "a" }, { id: "b" }] };

test("verifier node depends on existing implementers", () => {
  expect(afterArgs(run, ["a", "b", "gone"])).toEqual(["--after", "a,b"]);
});

test("no implementers: --parallel", () => {
  expect(afterArgs(run, [])).toEqual(["--parallel"]);
  expect(afterArgs(run, ["gone"])).toEqual(["--parallel"]);
});
