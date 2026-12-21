import { dlopen, FFIType } from "bun:ffi";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";

export interface OwnerPaths {
  readonly path: string;
  readonly legacy?: readonly string[];
}

const WINDOWS_OWNER = win32.join("E:\\agent-sandbox", "sandbox-update", "owner.lock");

export function ownerPaths(home: string, platform: NodeJS.Platform = process.platform, common = WINDOWS_OWNER, profile = homedir()): OwnerPaths {
  const local = join(home, "sandbox-update", "owner.lock");
  if (platform !== "win32") { return { path: local }; }
  const defaults = join(profile, ".harness-orch", "sandbox-update", "owner.lock");
  const legacy = [...new Set([local, defaults])].filter((file) => resolve(file).toLowerCase() !== resolve(common).toLowerCase());
  return { path: common, legacy };
}

function kernel() {
  return dlopen("kernel32.dll", { GetFileAttributesW: { args: [FFIType.ptr], returns: FFIType.u32 } });
}

let windows: ReturnType<typeof kernel> | undefined;

/** lstat alone does not expose every Windows reparse tag. Never accept an unknown attribute result. */
function checkEntry(file: string, directory: boolean): boolean {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat === undefined) { return false; }
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) {
    throw new Error(`Unsafe owner lock path: ${file}`);
  }
  if (process.platform === "win32") {
    windows ??= kernel();
    const attributes = windows.symbols.GetFileAttributesW(Buffer.from(`${file}\0`, "utf16le"));
    if (attributes === 0xffffffff || (attributes & 0x400) !== 0) {
      throw new Error(`Unreadable or reparse owner lock path: ${file}`);
    }
  }
  return true;
}

function checkDirectory(dir: string): void {
  const parent = dirname(dir);
  if (parent !== dir) { checkDirectory(parent); }
  if (!checkEntry(dir, true) && parent === dir) { throw new Error(`Missing owner lock drive: ${dir}`); }
}

/** Only Windows common locks have legacy paths. Never migrate or delete a legacy writer's files. */
export function checkOwnerPaths(path: string, legacy: readonly string[] | undefined, mode: "normal" | "reclaim" | "release" = "normal"): void {
  if (legacy === undefined) { return; }
  checkDirectory(dirname(resolve(path)));
  checkEntry(path, false);
  if (checkEntry(`${path}.reclaim`, false) && mode === "normal") {
    throw new Error(`Owner reclaim guard exists: ${path}.reclaim`);
  }
  if (mode === "release") { return; }
  for (const file of legacy) {
    checkDirectory(dirname(resolve(file)));
    if (checkEntry(file, false) || checkEntry(`${file}.reclaim`, false)) {
      throw new Error(`Legacy owner lock or reclaim guard exists: ${file}`);
    }
  }
}
