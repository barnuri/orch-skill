import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";

export const REPO_DIR: string = resolve(import.meta.dir, "../..");
export const DISPATCH: string = process.env["ORCH_DISPATCH"] || join(REPO_DIR, "skills/orch/scripts/dispatch.ts");
export const HOME: string = homedir();

export function which(name: string): string | null {
  if (name.includes("/")) return existsSync(name) ? name : null;
  return Bun.which(name);
}

export interface RunResult {
  code: number;
  out: string;
  err: string;
}

export function run(cmd: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}): RunResult {
  try {
    const p = Bun.spawnSync(cmd, {
      cwd: opts.cwd,
      env: opts.env ? ({ ...process.env, ...opts.env } as Record<string, string>) : process.env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
  } catch {
    return { code: 127, out: "", err: `${cmd[0]}: not found` };
  }
}

/** Runs a command with inherited stdio and returns its exit code. */
export async function runInherit(cmd: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<number> {
  const p = Bun.spawn(cmd, {
    cwd: opts.cwd,
    env: opts.env ? ({ ...process.env, ...opts.env } as Record<string, string>) : process.env,
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  });
  return await p.exited;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The live orch state dir. Tests and scratch homes must never resolve to it. */
export const REAL_ORCH_HOME: string = join(HOME, ".harness-orch");
export const WIPE_CONFIRM_ENV = "ORCH_CONFIRM_REAL_HOME_WIPE";

/**
 * True when removing `target` would remove the real state dir (or the user home that holds it).
 * Paths inside the state dir (a file under it) are fine; the dir itself or an ancestor is not.
 */
export function wouldRemoveRealHome(target: string, realHome: string = REAL_ORCH_HOME): boolean {
  const t = resolve(target).replace(/\/+$/, "");
  const r = resolve(realHome).replace(/\/+$/, "");
  return t === r || r.startsWith(t + "/") || t === "/";
}

/** Throws unless ORCH_CONFIRM_REAL_HOME_WIPE=1 when `target` is the real state dir or an ancestor. */
export function assertNotRealHome(target: string, env: Record<string, string | undefined> = process.env, realHome: string = REAL_ORCH_HOME): void {
  if (!wouldRemoveRealHome(target, realHome)) return;
  if (env[WIPE_CONFIRM_ENV] === "1") return;
  throw new Error(`refusing to remove ${target}: it is the real orch state dir (${realHome}). Set ${WIPE_CONFIRM_ENV}=1 to confirm.`);
}

/** Never rm: `trash` when available, otherwise a move under <fallbackDir>/.trash/<stamp>/. Refuses the real home. */
export function trashPath(target: string, fallbackDir: string): boolean {
  if (!existsSync(target)) return true;
  assertNotRealHome(target);
  if (which("trash") && run(["trash", target]).code === 0) return true;
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const yard = join(fallbackDir, ".trash", stamp);
  mkdirSync(yard, { recursive: true });
  renameSync(target, join(yard, target.split("/").pop() as string));
  return true;
}

export function ensureDir(p: string): void {
  mkdirSync(dirname(p), { recursive: true });
}

export function tmpDir(): string {
  return (process.env["TMPDIR"] ?? tmpdir()).replace(/[\/]+$/, "");
}

/**
 * A shell command line as an argv: `sh -c` where it exists, a `.cmd` file run by `cmd.exe` on Windows.
 * Windows cannot take the line as an argument: the process start escapes each `"` as `\"`, which cmd.exe does not
 * read, so `"C:\bun.exe" x` failed with "'\"C:\bun.exe\"' is not recognized". A file holds the line as written.
 * The file name is the line's hash, so the same line reuses one file.
 */
export function shellCommand(cmd: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return ["sh", "-c", cmd];
  const file = join(tmpDir(), `orch-sh-${createHash("sha1").update(cmd).digest("hex").slice(0, 16)}.cmd`);
  writeFileSync(file, `@echo off\r\n${cmd}\r\n`);
  return ["cmd.exe", "/d", "/c", file];
}
