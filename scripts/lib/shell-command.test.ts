import { describe, expect, test } from "bun:test";

import { run, shellCommand } from "./util.ts";

describe("shellCommand", () => {
  test("uses sh -c on POSIX and cmd.exe /c on Windows", () => {
    expect(shellCommand("echo hi", "linux")).toEqual(["sh", "-c", "echo hi"]);
    expect(shellCommand("echo hi", "darwin")).toEqual(["sh", "-c", "echo hi"]);
    expect(shellCommand("echo hi", "win32")).toEqual(["cmd.exe", "/d", "/s", "/c", "echo hi"]);
  });

  test("runs a quoted program path with spaces on this platform", () => {
    const r = run(shellCommand(`"${process.execPath}" -e "process.stdout.write('ok')"`));
    expect(r.out).toBe("ok");
  });
});
