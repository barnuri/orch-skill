import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { autoCleanup, DISPATCH, runCmdAsync, seedHome, tempDir } from "../helpers";

autoCleanup();

test("external test fixtures starting a real run do not detach a health watcher", async () => {
  const home = seedHome(tempDir("orch-real-"));
  const env = { NODE_ENV: "test", ORCH_NO_ANNOUNCE: undefined, ORCH_HEALTH_MONITOR: undefined };
  const result = await runCmdAsync([process.execPath, DISPATCH, "run", "start", "fixture"], { home, cwd: home, env });
  expect(result.rc, result.err).toBe(0);
  const watches = join(home, "watches");
  expect(existsSync(watches) ? readdirSync(watches) : []).toEqual([]);
});
