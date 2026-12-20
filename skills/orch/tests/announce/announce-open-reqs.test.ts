import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { tempDir, readJson, runCmd, DISPATCH, autoCleanup } from "../helpers";
autoCleanup();

const setup = async (reqs: any[], status = "running") => {
  const T = tempDir(), H = join(T, "home"), O = join(T, "orch");
  mkdirSync(join(O, "runs/r1"), { recursive: true }); mkdirSync(H, { recursive: true });
  writeFileSync(join(O, "runs/r1/state.json"), JSON.stringify({ run_id: "r1", status, coordinator: { session_id: "sess1" }, nodes: [{ id: "a", status: "done" }, { id: "b", status: "done" }] }));
  writeFileSync(join(O, "runs/r1/requirements.json"), JSON.stringify({ requirements: reqs }));
  const env = { HOME: H, HARNESS_ORCH_HOME: O, CLAUDE_CODE_SESSION_ID: "sess1", ANNOUNCE_NO_DAEMON: "1", ORCH_NO_ANNOUNCE: undefined as any };
  await runCmd(["bun", DISPATCH, "announce", "--quiet"], { env });
  return readJson(join(O, "activity/sess1.json"));
};

test("announce: 0 running with open requirements is active", async () => {
  const j = await setup([{ id: "R1", status: "open" }, { id: "R2", status: "open" }, { id: "R3", status: "done" }]);
  expect(j.active).toBe(true);
  expect(j.summary).toContain("0 running, 2/2");
  expect(j.summary).toContain("2 open reqs");
  expect(j.summary.length).toBeLessThanOrEqual(120);
});

test("announce: no open requirements and finished run stay clear", async () => {
  expect((await setup([{ id: "R1", status: "done" }])).active).toBe(false);
  expect((await setup([{ id: "R1", status: "open" }], "done")).active).toBe(false);
});
