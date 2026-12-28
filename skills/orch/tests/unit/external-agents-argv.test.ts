import { expect, test } from "bun:test";
import { ccodeArgv, cursorHeadlessFlags, devinArgv, kiroArgv } from "../../core/adapters/external-agents.ts";
import { VALID_HARNESSES } from "../../core/adapters/spawn.ts";

test("kiro runs headless and trusts tools only in the workspace run", () => {
  expect(kiroArgv("do x")).toEqual(["chat", "--no-interactive", "--trust-all-tools", "do x"]);
});

test("devin runs print mode with the permission bypass", () => {
  expect(devinArgv("do x")).toEqual(["-p", "do x", "--respect-workspace-trust", "false", "--permission-mode", "dangerous"]);
});

test("cursor headless flags and the new harness ids", () => {
  expect(cursorHeadlessFlags()).toEqual(["--force", "--trust"]);
  expect(VALID_HARNESSES).toEqual(expect.arrayContaining(["kiro", "devin", "ccode", "cursor-agent"]));
});

test("ccode runs print mode and may run commands", () => {
  expect(ccodeArgv("do x")).toEqual(["-p", "do x", "--output-format", "text", "--mode", "bypassPermissions"]);
});
