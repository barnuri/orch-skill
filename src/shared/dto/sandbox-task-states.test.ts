import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SandboxTaskListSchema, SandboxTaskQuerySchema, SandboxTaskStateSchema, TASK_STATES } from "./sandbox";
import { ACTIVE_STATES, STATE_PALETTE } from "../../web/pages/sandbox/task-view";
import { TASK_STATES as FILTER_STATES } from "../../web/pages/sandbox/task-filters";

/**
 * The producer's state set is agent-sandbox src/ui-api/schemas.ts TASK_STATES. agent-sandbox
 * tests/ui-api/contract.test.ts writes the same list to src/server/sandbox/contract/task-states.json.
 * This test fails when the consumer enums drift from that list.
 */
const producer = JSON.parse(readFileSync(join(import.meta.dir, "../../server/sandbox/contract/task-states.json"), "utf8")) as string[];

test("client task state enum equals the producer state set", () => {
  expect(([...TASK_STATES] as string[]).sort()).toEqual([...producer].sort());
  for (const state of producer) expect(SandboxTaskStateSchema.safeParse(state).success).toBe(true);
  expect(SandboxTaskStateSchema.safeParse("unknown-state").success).toBe(false);
});

test("filters, palette and active states cover every producer state", () => {
  expect(([...FILTER_STATES] as string[]).sort()).toEqual([...producer].sort());
  expect((Object.keys(STATE_PALETTE) as string[]).sort()).toEqual([...producer].sort());
  for (const state of ACTIVE_STATES) expect(producer).toContain(state as string);
});

test("new and legacy dismissals and unknown states coexist without weakening requests", () => {
  const task = { repo: "o/r", attempts: 1 };
  const { tasks } = SandboxTaskListSchema.parse({ tasks: [
    { ...task, id: "legacy", state: "failed", dismissed: { by: "me", at: "today" }, reason: "boom" },
    { ...task, id: "future", state: "waiting-new" },
    { ...task, id: "new", state: "dismissed" },
    { ...task, id: "failed", state: "failed", dismissed: null },
  ] });
  expect(tasks.map((item) => item.state)).toEqual(["dismissed", "waiting-new", "dismissed", "failed"]);
  expect(tasks[0]?.reason).toBe("boom");
  expect(SandboxTaskQuerySchema.safeParse({ state: "waiting-new" }).success).toBe(false);
  expect(SandboxTaskListSchema.safeParse({ tasks: [{ ...task, id: "broken", state: 5 }] }).success).toBe(false);
});
