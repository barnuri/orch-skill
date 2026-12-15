import { expect, test } from "bun:test";
import { RESULTS_OLDER_TEXT, sandboxErrorText } from "./sandbox-error";

test("a bare not found becomes a sentence", () => {
  expect(sandboxErrorText("not found")).toContain("does not offer the sandbox");
});
test("other messages pass through", () => {
  expect(sandboxErrorText("Rejected: bad path")).toBe("Rejected: bad path");
});

test("the results text names the update", () => {
  expect(RESULTS_OLDER_TEXT).toContain("older than this page");
});
