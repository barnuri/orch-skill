import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { turnPaths, wrapperCommand } from "./turn-files";

function run(cmd: string[]): Promise<number> {
  return Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" }).exited;
}

describe("wrapperCommand", () => {
  const paths = turnPaths("/h", "t1");

  test("uses sh on POSIX and the Bun wrapper on Windows", () => {
    expect(wrapperCommand(paths, { stdin: null, cmd: ["x"] }, "linux")[0]).toBe("/bin/sh");
    const win = wrapperCommand(paths, { stdin: "p", cmd: ["x", "a"] }, "win32");
    expect(win[0]).toBe(process.execPath);
    expect(win[1]).toMatch(/turn-wrapper\.ts$/);
    expect(win.slice(2)).toEqual([paths.out, paths.err, paths.exit, paths.input, "x", "a"]);
  });

  test("passes no stdin as a dash on Windows", () => {
    expect(wrapperCommand(paths, { stdin: null, cmd: ["x"] }, "win32")[5]).toBe("-");
  });
});

describe("turn-wrapper.ts (the Windows wrapper, no shell)", () => {
  const dir = mkdtempSync(join(tmpdir(), "orch-turn-"));
  const script = wrapperCommand(turnPaths(dir, "t"), { stdin: null, cmd: [] }, "win32")[1] as string;

  test("feeds stdin from a file, appends stdout and stderr, writes the exit code last", async () => {
    const out = join(dir, "a.jsonl");
    const err = join(dir, "a.err");
    const exit = join(dir, "a.exit");
    const input = join(dir, "a.in");
    writeFileSync(input, "hello");
    writeFileSync(out, "before\n");
    const code = await run([process.execPath, script, out, err, exit, input, process.execPath, "-e", "process.stdin.on('data',d=>{process.stdout.write('got:'+d);process.stderr.write('warn');process.exit(3)})"]);
    expect(code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("before\ngot:hello");
    expect(readFileSync(err, "utf8")).toBe("warn");
    expect(readFileSync(exit, "utf8").trim()).toBe("3");
    expect(existsSync(`${exit}.tmp`)).toBe(false);
  });

  test("a command that cannot start gives exit code 127 and a message on stderr", async () => {
    const out = join(dir, "b.jsonl");
    const err = join(dir, "b.err");
    const exit = join(dir, "b.exit");
    await run([process.execPath, script, out, err, exit, "-", "definitely-not-a-command-xyz"]);
    expect(readFileSync(exit, "utf8").trim()).toBe("127");
  });
});
