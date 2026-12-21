import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { InstallPlan, InstallPlanRow, InstallState, InstallStatus } from "../../../shared/dto/sandbox-install";
import { InstallerLock } from "./installer-lock";
import { ownerPaths, type OwnerPaths } from "../update/owner-paths";
import { UpdateOwnerLock } from "../update/update-owner-lock";
import { rolloutChildEnv } from "../update/rollout-child-env";
import { rolloutOutput } from "../update/rollout-output";
import type { InstallerConfig } from "./installer-config";
import { readGithubToken } from "./installer-config";
import type { InstallerCommand, InstallerCommands } from "./installer-commands";
import { needsResume, parsePlan } from "./plan-parser";
import { stackPlan } from "./stack-probe";

// eslint-disable-next-line no-control-regex -- strips terminal colour and cursor codes from installer output
const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;
const MAX_LINES = 2000;
const TAIL_LINES = 200;
const CHECK_TIMEOUT_MS = 120_000;
export const RESUME_MESSAGE = "Run the same command again: press Apply plan after the restart (Windows, WSL or Docker). It continues where it stopped.";

export class InstallerBusyError extends Error {}
export class InstallerPlanError extends Error {}

interface Finished {
  readonly code: number;
  readonly output: string;
}

export interface InstallerRunnerOptions {
  readonly home: string;
  readonly config: InstallerConfig;
  readonly commands: InstallerCommands;
  readonly platform?: NodeJS.Platform;
  readonly rolloutPaths?: OwnerPaths;
  /** The command that fetches a missing installer repo with the local GitHub login. */
  readonly clone?: (config: InstallerConfig) => InstallerCommand;
  readonly now?: () => Date;
  /** Reads the installed stack (cluster, helm release, images). Not used on Windows. */
  readonly probe?: () => Promise<readonly InstallPlanRow[]>;
}

interface Saved {
  state: InstallState;
  message: string;
  exitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  plan: InstallPlan | null;
  lines: string[];
}

const EMPTY: Saved = { state: "idle", message: "", exitCode: null, startedAt: null, finishedAt: null, plan: null, lines: [] };

type Listener = (line: string | null) => void;

/**
 * Runs the installer in two steps. `check` runs the installer in plan-only mode and keeps the plan.
 * `apply` runs the real install only for the plan the owner saw (its id), takes the one-install lock,
 * and streams every output line to listeners. The GitHub token comes from the local secrets file,
 * goes to the child as GH_TOKEN and is cut out of every output line. State survives a restart:
 * a run that died with the server shows as `resume`.
 */
export class InstallerRunner {
  private saved: Saved;
  private offset = 0;
  private readonly listeners = new Set<Listener>();
  private readonly lock: InstallerLock;
  private readonly stateFile: string;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;

  constructor(private readonly options: InstallerRunnerOptions) {
    const dir = join(options.home, "sandbox-installer");
    this.stateFile = join(dir, "state.json");
    this.lock = new InstallerLock(join(dir, "lock"));
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? (() => new Date());
    this.saved = this.load();
  }

  status(): InstallStatus {
    const { state, message, exitCode, startedAt, finishedAt, plan, lines } = this.saved;
    return {
      state, platform: this.platform, installerDir: this.options.config.dir, plan, message, exitCode, startedAt, finishedAt,
      lineCount: this.offset + lines.length, lines: lines.slice(-TAIL_LINES),
    };
  }

  /** Lines with an absolute index at or after `from`, for the event stream. */
  linesFrom(from: number): { readonly lines: string[]; readonly next: number } {
    const start = Math.max(0, from - this.offset);
    return { lines: this.saved.lines.slice(start), next: this.offset + this.saved.lines.length };
  }

  get running(): boolean {
    return this.saved.state === "running" || this.saved.state === "checking";
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs the installer in plan-only mode and stores the plan. Changes nothing on the host. */
  async check(): Promise<InstallStatus> {
    this.takeLock();
    try {
      this.begin("checking", "Checking this host. Nothing is installed.");
      const output: string[] = [];
      const secret = readGithubToken(this.options.config.tokenFile);
      const installed = this.platform === "win32" || this.options.probe === undefined ? [] : await this.options.probe();
      if (installed.length > 0 && installed.every((row) => row.status === "present")) {
        this.saved.plan = stackPlan(installed);
        return this.end("ready", "The stack is installed and running. Nothing to install.", 0);
      }
      if (!existsSync(this.options.config.dir)) {
        const planned = `The installer repo is missing. Apply plan fetches ${this.options.config.repo} into ${this.options.config.dir} with the local GitHub login, then installs.`;
        this.saved.plan = { id: "fetch-installer", rows: [{ name: "installer repo", status: "missing", detail: this.options.config.repo, action: "gh repo clone" }], nextStep: planned, upToDate: false };
        return this.end("ready", planned, null);
      }
      const check = this.options.commands.check();
      const first = await this.execute(check, secret, CHECK_TIMEOUT_MS, (line) => output.push(line));
      const info = this.options.commands.info();
      const infoOutput: string[] = [];
      if (info !== null) await this.execute(info, secret, CHECK_TIMEOUT_MS, (line) => infoOutput.push(line));
      const text = output.join("\n");
      this.saved.lines = [...output, ...infoOutput];
      this.saved.plan = parsePlan(this.platform, text, infoOutput.join("\n"), check.argv.join(" "));
      if (first.code !== 0 || this.saved.plan.rows.length === 0) {
        return this.end("failed", `The check exited with code ${first.code}. Read the output below.`, first.code);
      }
      return this.end("ready", this.saved.plan.nextStep, 0);
    } catch (error: unknown) {
      return this.end("failed", error instanceof Error ? error.message : "The check failed.", null);
    } finally {
      this.lock.release();
    }
  }

  /** Starts the real install in the background. Throws when another install runs or the plan is stale. */
  apply(planId: string): InstallStatus {
    if (this.running) throw new InstallerBusyError("Another install is running on this host.");
    const plan = this.saved.plan;
    if (plan === null || plan.id !== planId || !["ready", "failed", "resume"].includes(this.saved.state)) {
      throw new InstallerPlanError("Run the check first. Apply works only for the plan on screen.");
    }
    this.takeLock();
    const owner = this.platform === "win32" ? new UpdateOwnerLock(this.options.rolloutPaths ?? ownerPaths(this.options.home, this.platform)) : null;
    if (owner !== null && !owner.acquire()) {
      this.lock.release();
      throw new InstallerBusyError(`Sandbox rollout blocked: ${owner.diagnostic}`);
    }
    const release = (): void => {
      owner?.release();
      this.lock.release();
    };
    try {
      this.begin("running", "Installing. Keep this page open or come back, the install continues.");
    } catch (error: unknown) {
      release();
      throw error;
    }
    void this.runApply().finally(release);
    return this.status();
  }

  private async runApply(): Promise<void> {
    const secret = readGithubToken(this.options.config.tokenFile);
    try {
      if (!existsSync(this.options.config.dir)) {
        const clone = this.options.clone?.(this.options.config);
        if (clone === undefined) {
          this.end("failed", "The installer repo is missing and no fetch command is configured.", null);
          return;
        }
        const fetched = await this.execute(clone, secret, CHECK_TIMEOUT_MS, (line) => this.push(line));
        if (fetched.code !== 0) {
          this.end("failed", `Fetching the installer failed with code ${fetched.code}. Run gh auth login as the owner, then press Apply plan again.`, fetched.code);
          return;
        }
      }
      const result = await this.execute(this.options.commands.apply(), secret, null, (line) => this.push(line));
      if (needsResume(result.output)) this.end("resume", RESUME_MESSAGE, result.code);
      else if (result.code === 0) this.end("done", "The install finished.", 0);
      else this.end("failed", `The installer exited with code ${result.code}. Fix the line above, then press Apply plan again.`, result.code);
    } catch (error: unknown) {
      this.end("failed", error instanceof Error ? error.message : "The install failed.", null);
    }
  }

  private takeLock(): void {
    if (this.running || !this.lock.acquire()) throw new InstallerBusyError("Another install is running on this host.");
  }

  private begin(state: InstallState, message: string): void {
    this.saved = { ...this.saved, state, message, exitCode: null, startedAt: this.now().toISOString(), finishedAt: null, lines: [] };
    this.offset = 0;
    this.persist();
    this.emit(null);
  }

  private end(state: InstallState, message: string, exitCode: number | null): InstallStatus {
    this.saved = { ...this.saved, state, message, exitCode, finishedAt: this.now().toISOString() };
    if (state === "done") this.saved.plan = null;
    this.persist();
    this.emit(null);
    return this.status();
  }

  private push(line: string): void {
    this.saved.lines.push(line);
    if (this.saved.lines.length > MAX_LINES) {
      const drop = this.saved.lines.length - MAX_LINES;
      this.saved.lines.splice(0, drop);
      this.offset += drop;
    }
    this.emit(line);
  }

  private emit(line: string | null): void {
    for (const listener of this.listeners) listener(line);
  }

  private async execute(command: InstallerCommand, secret: string, timeoutMs: number | null, onLine: (line: string) => void): Promise<Finished> {
    const env = rolloutChildEnv();
    if (secret !== "") {
      env.GH_TOKEN = secret;
      env.GITHUB_TOKEN = secret;
    }
    const proc = Bun.spawn([...command.argv], { cwd: existsSync(command.cwd) ? command.cwd : this.options.home, env, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(timeoutMs === null ? {} : { timeout: timeoutMs }) });
    const collected: string[] = [];
    const clean = (line: string): string => {
      const plain = line.replace(ANSI, "");
      return secret === "" ? plain : plain.split(secret).join("***");
    };
    const collect = (part: string): void => {
      const line = clean(part);
      collected.push(line);
      onLine(line);
    };
    const { code } = await rolloutOutput(proc, collect, collect);
    return { code, output: collected.join("\n") };
  }

  private load(): Saved {
    try {
      const saved = JSON.parse(readFileSync(this.stateFile, "utf8")) as Saved;
      if (saved.state === "running" || saved.state === "checking") {
        const resumed = saved.state === "running";
        return { ...saved, state: resumed ? "resume" : "idle", message: resumed ? RESUME_MESSAGE : "", finishedAt: this.now().toISOString() };
      }
      return saved;
    } catch {
      return { ...EMPTY, lines: [] };
    }
  }

  private persist(): void {
    mkdirSync(join(this.options.home, "sandbox-installer"), { recursive: true });
    const tmp = `${this.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.saved));
    renameSync(tmp, this.stateFile);
  }
}
