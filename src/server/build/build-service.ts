import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

import type { BuildCommit, BuildInfo, DeployInfo } from "../../shared/types/build-info";
import { explainGitError, safeDirectoryArgs } from "./git-safe";
import { lastFailure, readCurrent } from "./deploy-status";
import { EVERY_MS, FIRST_MS, Periodic, type Timers } from "./periodic";

export const TIMEOUT_MS: number = 20_000;
const MAX_COMMITS = 20;
const MAX_FILES = 8;
const SCAN_DIRS: readonly string[] = ["src", "skills/orch/scripts", "skills/orch/references"];
const SCAN_PATTERNS: readonly string[] = SCAN_DIRS.map((d) => `${d}/**/*`);
const FIELD = "\u001f";

export interface BuildServiceOptions {
  root: string;
  /** The orch home; when set, the refresh also reads deploy/current.json and counts the commits behind master. */
  home?: string;
  /** Hard cap for one refresh; the git children are killed when it passes. */
  timeoutMs?: number;
  gitBin?: string;
  firstMs?: number;
  everyMs?: number;
  timers?: Timers;
}

export type Core = Omit<BuildInfo, "busy">;

export function isTracked(path: string): boolean {
  return !path.split("/").includes("node_modules") && !/\.test\.[^/]*$/.test(path);
}

/** Plugin version of the checkout, or null when the manifest is missing or unreadable. */
export function readOrchVersion(root: string): string | null {
  try {
    const manifest = JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8")) as { plugins?: { version?: unknown }[]; metadata?: { version?: unknown } };
    const v = manifest.plugins?.[0]?.version ?? manifest.metadata?.version;
    return typeof v === "string" && v !== "" ? v : null;
  } catch {
    return null;
  }
}

export function parseCommits(log: string): BuildCommit[] {
  return log
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = "", subject = "", date = "", author = ""] = line.split(FIELD);
      return { sha, subject, date, author };
    });
}

/** `https://github.com/o/r` from an origin URL (https or ssh form); null for any other host. */
export function githubWebUrl(remote: string): string | null {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m === null ? null : `https://github.com/${m[1]}`;
}

const SHA = /^[0-9a-f]{40,64}$/;

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

/** The git dir (a worktree's own dir when .git is a pointer file) and the common dir holding refs. */
export function gitDirs(root: string): { gitDir: string; commonDir: string } {
  const dotGit = join(root, ".git");
  const pointer = readText(dotGit)?.match(/^gitdir:\s*(.+)$/)?.[1];
  const gitDir = pointer ? resolve(root, pointer.trim()) : dotGit;
  const common = readText(join(gitDir, "commondir"));
  return { gitDir, commonDir: common ? resolve(gitDir, common) : gitDir };
}

/** Reads HEAD from the .git files, so no git process can time out under load. Null when the root is not a repo. */
export function readHeadSha(root: string): string | null {
  const { gitDir, commonDir } = gitDirs(root);
  const head = readText(join(gitDir, "HEAD"));
  if (head === null) return null;
  if (!head.startsWith("ref: ")) return SHA.test(head) ? head : null;
  const ref = head.slice(5).trim();
  for (const dir of [gitDir, commonDir]) {
    const sha = readText(join(dir, ref));
    if (sha !== null && SHA.test(sha)) return sha;
  }
  const packed = readText(join(commonDir, "packed-refs")) ?? "";
  for (const line of packed.split("\n")) {
    const [sha, name] = line.split(" ");
    if (name === ref && sha !== undefined && SHA.test(sha)) return sha;
  }
  return null;
}

/**
 * Records what this process booted with, and answers "does the code on disk differ?". One background refresh runs
 * `firstMs` after `start()` and then every `everyMs` (git at nice 19, killed after `timeoutMs`, one at a time; a failed
 * refresh keeps the last value). `current()` only reads memory.
 */
export class BuildService {
  readonly bootAt: string;
  readonly bootHead: string | null;
  private readonly root: string;
  private readonly home: string | null;
  private readonly gitBin: string;
  private readonly timeoutMs: number;
  private readonly periodic: Periodic<Core>;

  constructor(options: BuildServiceOptions) {
    this.root = options.root;
    this.home = options.home ?? null;
    this.gitBin = options.gitBin ?? "git";
    this.bootAt = new Date().toISOString();
    this.bootHead = readHeadSha(this.root);
    const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.timeoutMs = timeoutMs;
    this.periodic = new Periodic<Core>((signal) => this.compute(signal), {
      timeoutMs,
      firstMs: options.firstMs ?? FIRST_MS,
      everyMs: options.everyMs ?? EVERY_MS,
      ...(options.timers === undefined ? {} : { timers: options.timers }),
      // Before any good result, a failure is reported with the HEAD from the files, so a deploy can see its sha.
      onFirstError: (err) => this.empty(err instanceof Error ? err.message : String(err), readHeadSha(this.root)),
    });
  }

  /** Starts the background refresh timers (unref'd). */
  start(): void {
    this.periodic.start();
  }

  stop(): void {
    this.periodic.stop();
  }

  /** The last refresh result; before the first one ends, the boot HEAD and current.json with no other detail. Never runs git. */
  current(): Core {
    return this.periodic.get() ?? this.empty(null, this.bootHead);
  }

  /** Fetches origin (killed after `timeoutMs`), then refreshes. A failed fetch rejects with the git error. */
  async check(): Promise<Core> {
    await this.git(["fetch", "origin", "--quiet"], AbortSignal.timeout(this.timeoutMs));
    return this.refresh();
  }

  /** Runs one refresh now (skipped when one is running) and answers the current value; never rejects. */
  async refresh(): Promise<Core> {
    await this.periodic.tick();
    return this.current();
  }

  private empty(error: string | null, head: string | null = null): Core {
    return {
      deploy: this.bootDeploy(),
      repo_url: null,
      orch_version: readOrchVersion(this.root),
      update: { available: true, reason: null, setup: false, command: null },
      boot_at: this.bootAt,
      boot_head: this.bootHead,
      head,
      branch: null,
      stale: false,
      reasons: [],
      missing_commits: [],
      missing_total: 0,
      changed_files: { count: 0, newest: [] },
      uncommitted: { count: 0 },
      error,
    };
  }

  /** git at nice 19 (no nice on Windows); the abort signal (the refresh timeout) kills it. */
  private async git(args: string[], signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const cmd = [this.gitBin, ...safeDirectoryArgs(this.root), "-C", this.root, ...args];
    const proc = Bun.spawn(process.platform === "win32" ? cmd : ["nice", "-n", "19", ...cmd], { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal, killSignal: "SIGKILL" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    signal.throwIfAborted();
    if (code !== 0) {
      throw new Error(`git ${args[0] ?? ""} failed: ${explainGitError(this.root, err)}`);
    }
    return out;
  }

  private async changedFiles(bootMs: number, signal: AbortSignal): Promise<{ count: number; newest: { path: string; mtime: string }[] }> {
    const changed: { path: string; ms: number }[] = [];
    for (const pattern of SCAN_PATTERNS) {
      for await (const file of new Bun.Glob(pattern).scan({ cwd: this.root, absolute: true, onlyFiles: true })) {
        signal.throwIfAborted();
        const path = relative(this.root, file);
        if (!isTracked(path)) {
          continue;
        }
        const info = await stat(file).catch(() => null);
        if (info !== null && info.mtimeMs > bootMs) {
          changed.push({ path, ms: info.mtimeMs });
        }
      }
    }
    changed.sort((a, b) => b.ms - a.ms);
    return { count: changed.length, newest: changed.slice(0, MAX_FILES).map((f) => ({ path: f.path, mtime: new Date(f.ms).toISOString() })) };
  }

  /** Deploy state from current.json alone (no git), so the header shows the version before the first check. */
  private bootDeploy(): DeployInfo | null {
    if (this.home === null) return null;
    const cur = readCurrent(this.home);
    const failed = lastFailure(this.home);
    if (cur === null && failed === null) return null;
    return { sha: cur?.sha ?? null, short: cur === null ? null : cur.sha.slice(0, 7), ref: cur?.ref ?? null, deployed_at: cur?.deployed_at ?? null, behind: null, failed, missing: [] };
  }

  private async deployInfo(signal: AbortSignal): Promise<DeployInfo | null> {
    if (this.home === null) {
      return null;
    }
    const cur = readCurrent(this.home);
    const failed = lastFailure(this.home);
    if (cur === null && failed === null) {
      return null;
    }
    let behind: number | null = null;
    let missing: BuildCommit[] = [];
    if (cur !== null) {
      const hasOrigin = (await this.git(["rev-parse", "--verify", "--quiet", "origin/master"], signal).catch(() => "")).trim() !== "";
      const range = `${cur.sha}..${hasOrigin ? "origin/master" : "master"}`;
      const [n, log] = await Promise.all([
        this.git(["rev-list", "--count", range], signal).catch(() => ""),
        this.git(["log", `--format=%H${FIELD}%s${FIELD}%cI${FIELD}%an`, "-n", String(MAX_COMMITS), range], signal).catch(() => ""),
      ]);
      behind = /^\d+$/.test(n.trim()) ? Number(n.trim()) : null;
      missing = parseCommits(log);
    }
    return { sha: cur?.sha ?? null, short: cur === null ? null : cur.sha.slice(0, 7), ref: cur?.ref ?? null, deployed_at: cur?.deployed_at ?? null, behind, failed, missing };
  }

  private async compute(signal: AbortSignal): Promise<Core> {
    const sha = readHeadSha(this.root) ?? (await this.git(["rev-parse", "HEAD"], signal)).trim();
    const [branch, status, files, deploy, remote] = await Promise.all([
      this.git(["rev-parse", "--abbrev-ref", "HEAD"], signal),
      this.git(["status", "--porcelain"], signal),
      this.changedFiles(Date.parse(this.bootAt), signal),
      this.deployInfo(signal),
      this.git(["remote", "get-url", "origin"], signal).catch(() => ""),
    ]);
    let commits: BuildCommit[] = [];
    let total = 0;
    if (this.bootHead !== null && sha !== this.bootHead) {
      const range = `${this.bootHead}..${sha}`;
      const [log, count] = await Promise.all([
        this.git(["log", `--format=%H${FIELD}%s${FIELD}%cI${FIELD}%an`, "-n", String(MAX_COMMITS), range], signal),
        this.git(["rev-list", "--count", range], signal),
      ]);
      commits = parseCommits(log);
      total = Number.parseInt(count.trim(), 10) || commits.length;
    }
    const reasons: ("commits" | "files")[] = [];
    if (this.bootHead !== null && sha !== this.bootHead) {
      reasons.push("commits");
    }
    if (files.count > 0) {
      reasons.push("files");
    }
    return {
      ...this.empty(null),
      deploy,
      repo_url: githubWebUrl(remote),
      head: sha,
      branch: branch.trim(),
      stale: reasons.length > 0,
      reasons,
      missing_commits: commits,
      missing_total: total,
      changed_files: files,
      uncommitted: { count: status.split("\n").filter((l) => l !== "").length },
    };
  }
}
