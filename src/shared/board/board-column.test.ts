import { describe, expect, test } from "bun:test";
import { NODE_STATUSES } from "../types/node-status";
import { BOARD_COLUMNS, boardColumn, sandboxTaskColumn, type BoardColumnInput } from "./board-column";

const base = (node: Record<string, unknown>, extra: Partial<BoardColumnInput> = {}): BoardColumnInput =>
  ({ node: { status: "waiting", ...node }, runPaused: false, waitingOn: [], pr: null, requirementStatus: null, ...extra }) as BoardColumnInput;

describe("boardColumn", () => {
  const cases: [string, BoardColumnInput, string][] = [
    ["merged pr wins", base({ status: "running" }, { pr: { state: "merged" } }), "done"],
    ["stopped", base({ status: "stopped" }), "cancelled"],
    ["covered", base({ status: "covered" }), "cancelled"],
    ["skipped", base({ status: "skipped" }), "cancelled"],
    ["closed pr", base({ status: "done" }, { pr: { state: "closed" } }), "cancelled"],
    ["superseded", base({ status: "waiting" }, { requirementStatus: "superseded" }), "cancelled"],
    ["blocked-user", base({ status: "blocked-user" }), "needs-me"],
    ["needs_user", base({ needs_user: "login" }), "needs-me"],
    ["error", base({ status: "error" }), "failed"],
    ["done unverified", base({ status: "done", unverified: true }), "needs-me"],
    ["done unverified manually reviewed", base({ status: "done", unverified: true, reviewed: true, reviewed_at: "2026-01-01T00:00:00Z" }), "done"],
    ["done unverified, result only (no reviewed_at)", base({ status: "done", unverified: true, reviewed: true }), "needs-me"],
    ["done open pr", base({ status: "done" }, { pr: { state: "open" } }), "needs-me"],
    ["done unknown pr", base({ status: "done" }, { pr: { state: "unknown" } }), "done"],
    ["done", base({ status: "done" }), "done"],
    ["running stalled", base({ status: "running", stalled: true }), "stalled"],
    ["running paused", base({ status: "running" }, { runPaused: true }), "stalled"],
    ["running", base({ status: "running" }), "in-progress"],
    ["waiting hold", base({ hold: "x" }), "stalled"],
    ["waiting deps", base({}, { waitingOn: ["a"] }), "stalled"],
    ["waiting retry", base({ next_retry_at: "t" }), "stalled"],
    ["waiting ready", base({}), "open"],
    ["unknown", base({ status: "weird" }), "open"],
  ];
  for (const [name, input, column] of cases) test(name, () => expect(boardColumn(input) as string).toBe(column));

  test("every node status maps to one known column", () => {
    for (const status of NODE_STATUSES) expect(BOARD_COLUMNS).toContain(boardColumn(base({ status })));
  });
});

describe("sandboxTaskColumn", () => {
  const table: [string, string][] = [
    ["queued", "open"], ["running", "in-progress"], ["waiting-quota", "stalled"], ["failed", "failed"],
    ["pr-open", "needs-me"], ["done", "done"], ["merged", "done"], ["refused", "cancelled"], ["cancelled", "cancelled"], ["new-thing", "open"],
  ];
  for (const [state, column] of table) test(state, () => expect(sandboxTaskColumn({ state }) as string).toBe(column));
  test("pr-open merged", () => expect(sandboxTaskColumn({ state: "pr-open", merged: true })).toBe("done"));
});

import { runColumn } from "./board-column";
describe("runColumn", () => {
  const r = (o: Partial<Parameters<typeof runColumn>[0]>) => runColumn({ status: "running", waitingOnUser: 0, stale: 0, ...o });
  const table: [string, ReturnType<typeof runColumn>, Partial<Parameters<typeof runColumn>[0]>][] = [
    ["running", "in-progress", {}], ["asks", "needs-me", { waitingOnUser: 1 }], ["paused", "stalled", { paused: true }], ["stale", "stalled", { stale: 2 }],
    ["error", "failed", { status: "error" }], ["cancelled", "cancelled", { status: "cancelled" }], ["stopped", "cancelled", { stopped: true }],
    ["done", "done", { status: "done" }], ["covered", "cancelled", { status: "covered" }], ["unknown", "open", { status: "x" }],
  ];
  for (const [n, col, o] of table) test(n, () => expect(r(o)).toBe(col));
});
