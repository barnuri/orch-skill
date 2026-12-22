import { expect, test } from "bun:test";
import { nodeStateOf } from "../../../skills/orch/core/runs/projection";

// The watchdog uses nodeStateOf: a ready node with no prompt is needs-prompt, not ready.
test("a waiting node with met deps and no prompt is needs-prompt; with a prompt it is ready", () => {
  const run = { nodes: [{ id: "a", status: "done" }, { id: "b", status: "waiting" }, { id: "c", status: "waiting", prompt: "x" }], edges: [["a", "b"], ["a", "c"]] as [string, string][] };
  expect(nodeStateOf(run, run.nodes[1]!).state).toBe("needs-prompt");
  expect(nodeStateOf(run, run.nodes[2]!).state).toBe("ready");
});
