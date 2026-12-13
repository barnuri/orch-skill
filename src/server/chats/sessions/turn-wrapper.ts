// Windows twin of the `sh` WRAPPER in turn-files.ts: run one chat-turn command with stdin from a file, stdout and
// stderr appended to files, then write the exit code atomically (tmp file, then rename). Run as
// `bun turn-wrapper.ts <out> <err> <exit> <in|-> <cmd> [args...]`. No shell is involved, so it works where
// `/bin/sh` does not exist.
import { closeSync, openSync, renameSync, writeFileSync } from "node:fs";

const [out, err, exitFile, input, ...cmd] = process.argv.slice(2);
if (out === undefined || err === undefined || exitFile === undefined || input === undefined || cmd.length === 0) {
  process.stderr.write("usage: turn-wrapper <out> <err> <exit> <in|-> <cmd> [args...]\n");
  process.exit(2);
}

const outFd = openSync(out, "a");
const errFd = openSync(err, "a");
const inFd = input === "-" ? null : openSync(input, "r");
let code = 127;
try {
  const resolved = Bun.which(cmd[0] as string) ?? (cmd[0] as string);
  const proc = Bun.spawn([resolved, ...cmd.slice(1)], { stdin: inFd ?? "ignore", stdout: outFd, stderr: errFd });
  code = await proc.exited;
} catch (e) {
  writeFileSync(errFd, `orch-turn: could not start ${cmd[0]}: ${(e as Error).message}\n`);
} finally {
  closeSync(outFd);
  closeSync(errFd);
  if (inFd !== null) closeSync(inFd);
  writeFileSync(`${exitFile}.tmp`, `${code}\n`);
  renameSync(`${exitFile}.tmp`, exitFile);
}
