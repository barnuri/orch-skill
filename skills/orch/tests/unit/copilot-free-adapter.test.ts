import { expect, test } from "bun:test";
import { copilotFreeArgv, isCopilotFree } from "../../core/adapters/copilot.ts";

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
