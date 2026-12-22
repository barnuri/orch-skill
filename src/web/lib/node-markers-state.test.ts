import { expect, test } from "bun:test";
import { nodeMarkers } from "./node-markers";

const node = { id: "n", status: "waiting" } as never;
const mk = (state: string, blocked_by: string[] = []) => nodeMarkers(node, { nowMs: 0, ready: new Set(), states: new Map([["n", { state, blocked_by }]]) }).map((m) => m.word);

test("the node badge shows queued, needs prompt and blocked-by from the scheduler state", () => {
  expect(mk("queued")).toEqual(["queued"]);
  expect(mk("needs-prompt")).toEqual(["needs prompt"]);
  expect(mk("blocked", ["a", "b"])).toEqual(["blocked by a, b"]);
});
