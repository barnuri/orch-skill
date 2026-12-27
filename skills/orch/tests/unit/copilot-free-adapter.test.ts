import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copilotFreeArgv, copilotNodeDirs, isCopilotFree } from "../../core/adapters/copilot.ts";

test("the free profile (model auto) is detected, a named model is not", () => {
  expect(isCopilotFree(["--model", "auto"], {})).toBe(true);
  expect(isCopilotFree(["--model", "claude-sonnet-5-5"], {})).toBe(false);
  expect(isCopilotFree([], { ORCH_COPILOT_FREE: "1" })).toBe(true);
  expect(isCopilotFree([], {})).toBe(false);
});

test("the argv is headless, drops --model auto, never allows all paths and never carries a token", () => {
  const argv = copilotFreeArgv("fix it", ["--model", "auto", "--extra"]);
  expect(argv).toEqual(["-p", "fix it", "-s", "--no-ask-user", "--no-auto-update", "--allow-all-tools", "--extra"]);
  expect(argv).not.toContain("--model");
  expect(argv).not.toContain("--allow-all-paths");
  expect(argv.join(" ")).not.toMatch(/gh[pousr]_|token/i);
});

test("the node out folder and the orch home are added, so the handoff and node result are reachable", () => {
  const out = mkdtempSync(join(tmpdir(), "copilot-out-"));
  const home = mkdtempSync(join(tmpdir(), "copilot-home-"));
  const dirs = copilotNodeDirs({ ORCH_NODE_OUT: out, HARNESS_ORCH_HOME: home, OTHER: "/x" });
  expect(dirs).toEqual([out, home]);
  // A missing orch home stays out; a missing node out folder is created (the live a8294eea run had none, so the handoff mkdir was refused).
  const fresh = join(out, "missing", "node");
  expect(copilotNodeDirs({ ORCH_NODE_OUT: fresh, HARNESS_ORCH_HOME: join(home, "missing") })).toEqual([fresh]);
  const argv = copilotFreeArgv("fix it", ["--model", "auto"], dirs);
  expect(argv).toContain(`--add-dir=${out}`);
  expect(argv).toContain(`--add-dir=${home}`);
  expect(argv).not.toContain("--allow-all-paths");
});
