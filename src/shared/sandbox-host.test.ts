import { describe, expect, test } from "bun:test";
import { sandboxParentId } from "./sandbox-host";

describe("sandboxParentId", () => {
  test("the built-in sandbox host belongs to the local orch", () => {
    expect(sandboxParentId("agent-sandbox")).toBe("local");
  });
  test("a remote's sandbox host belongs to that remote", () => {
    expect(sandboxParentId("windows-pc--agent-sandbox")).toBe("windows-pc");
  });
  test("any other host has no parent", () => {
    expect(sandboxParentId("local")).toBeNull();
    expect(sandboxParentId("windows-pc")).toBeNull();
  });
});
