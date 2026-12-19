import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SandboxTaskStateSchema, TASK_STATES } from "./sandbox";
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
