import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { run, shellCommand } from "./util.ts";

describe("shellCommand", () => {
  test("uses sh -c on POSIX and a .cmd file run by cmd.exe on Windows", () => {
    expect(shellCommand("echo hi", "linux")).toEqual(["sh", "-c", "echo hi"]);
    expect(shellCommand("echo hi", "darwin")).toEqual(["sh", "-c", "echo hi"]);
    const win = shellCommand("echo hi", "win32");
    expect(win.slice(0, 3)).toEqual(["cmd.exe", "/d", "/c"]);
    expect(win[3]).toMatch(/orch-sh-[0-9a-f]{16}\.cmd$/);
    expect(readFileSync(win[3] as string, "utf8")).toBe("@echo off\r\necho hi\r\n");
  });

  test("runs a quoted program path with spaces on this platform", () => {
    const r = run(shellCommand(`"${process.execPath}" -e "process.stdout.write('ok')"`));
    expect(r.out).toBe("ok");
  });
});
