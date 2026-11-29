import { expect, test } from "bun:test";
import { bindApply } from "../../core/commands/owners.ts";
import type { RunState } from "../../core/state/store.ts";
import type { Ctx } from "../../core/runs/node.ts";

test("an opencode owner binding records the resumable session id", () => {
  const run = { run_id: "r1", nodes: [{ id: "n1", session: crypto.randomUUID() }] } as unknown as RunState;
  const ctx = { runId: "r1", now: "2026-11-29T00:00:00Z", by: "test", owners: [], events: [] } as unknown as Ctx;

  bindApply(run, ctx, "n1", "session", "ses_resumable123", "literal");

  expect(run.nodes[0]?.owner_id).toBe("ses_resumable123");
  expect(run.nodes[0]?.session).toBe("ses_resumable123");
  expect(ctx.owners).toEqual([{ file: "ses_resumable123.json", body: { run: "r1", node: "n1", since: "2026-11-29T00:00:00Z" } }]);
});
