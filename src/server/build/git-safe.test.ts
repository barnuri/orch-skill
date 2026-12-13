import { describe, expect, test } from "bun:test";

import { explainGitError, safeDirectoryArgs, safeDirectoryFix } from "./git-safe";

describe("git safe.directory helpers", () => {
  test("a Windows path is passed to git with forward slashes", () => {
    expect(safeDirectoryArgs("C:\\Users\\svc\\orch")).toEqual(["-c", "safe.directory=C:/Users/svc/orch"]);
    expect(safeDirectoryFix("C:\\Users\\svc\\orch")).toBe('git config --global --add safe.directory "C:/Users/svc/orch"');
  });

  test("only a dubious-ownership refusal gets the fix command", () => {
    expect(explainGitError("/r", "fatal: detected dubious ownership in repository at '/r'")).toContain('safe.directory "/r"');
    expect(explainGitError("/r", "fatal: not a git repository")).toBe("fatal: not a git repository");
  });
});
