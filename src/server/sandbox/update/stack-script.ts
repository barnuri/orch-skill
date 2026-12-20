import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { StackPlan } from "../../../shared/dto/sandbox-update";
import { StackPlanSchema } from "../../../shared/dto/sandbox-update";
import { readRunningRefs, reconcilePlan, type DeploymentList } from "./running-images";
import { WindowsMinikubeKey } from "./windows-minikube-key";
import { INSTALLER_DIR_ENV, INSTALLER_DIR_FILE, readGithubToken, type InstallerConfig } from "../installer/installer-config";

/** The raw result line of `scripts/update-stack.ts apply`. */
export interface ScriptResult {
  readonly ok: boolean;
  readonly message: string;
  readonly stage: string | null;
  readonly fix: string | null;
  readonly rolledBack: boolean;
  readonly applied: readonly { readonly id: string; readonly tag: string }[];
}

export type ScriptEvent = { readonly event: "step"; readonly message: string } | { readonly event: "log"; readonly line: string } | { readonly event: "result"; readonly result: ScriptResult };

export interface ApplyArgs {
  readonly confirmRunningTasks: boolean;
  readonly images?: readonly string[];
}

/** What the runner needs from the agent-sandbox script. Tests replace it with a fake. */
export interface StackScript {
  plan(): Promise<StackPlan>;
  /** Runs the update. Resolves with the exit code and the stderr tail. */
  apply(args: ApplyArgs, onEvent: (event: ScriptEvent) => void): Promise<{ readonly code: number; readonly stderr: string }>;
}

/**
 * The Windows orch service runs as LocalSystem while the checkouts belong to the user, so git stops with "dubious ownership".
 * The update only reads and fetches these checkouts. This lets the child processes (and the git calls they make) accept them, for this run only.
 */
export const SAFE_DIRECTORY_ENV: Readonly<Record<string, string>> = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" };

const SCRIPT = join("scripts", "update-stack.ts");
const PLAN_TIMEOUT_MS = 90_000;
const IMMUTABLE_TAG = /^sha-(?:par)?[0-9a-f]{7,40}$/;

export interface StackScriptOptions {
  readonly config: InstallerConfig;
  /** Checkout of this orch (the one that serves the dashboard). The script reads origin/master from it. */
  readonly orchSkillDir: string;
  readonly llmHubDir: string | null;
  readonly bun?: string;
  /** Test seam: the check of the minikube key. */
  readonly minikubeKey?: WindowsMinikubeKey;
}

async function run(argv: readonly string[], cwd: string, env: Record<string, string | undefined>, timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([...argv], { cwd, env, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }) });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}

/** Runs `scripts/update-stack.ts` from the agent-sandbox checkout. The GitHub token goes to the child only as GH_TOKEN and never into output. */
export class BunStackScript implements StackScript {
  constructor(private readonly options: StackScriptOptions) {}

  private get env(): Record<string, string | undefined> {
    const token = readGithubToken(this.options.config.tokenFile);
    return { ...process.env, ...SAFE_DIRECTORY_ENV, ...(token === "" ? {} : { GH_TOKEN: token, GITHUB_TOKEN: token }) };
  }

  private flags(): string[] {
    return ["--orch-skill-dir", this.options.orchSkillDir, ...(this.options.llmHubDir === null ? [] : ["--llm-hub-dir", this.options.llmHubDir])];
  }

  /** Fast-forwards a clean installer checkout to origin/master, so the script it runs is the current one. A dirty or diverged checkout is left as is. */
  private async refreshCheckout(): Promise<void> {
    const dir = this.options.config.dir;
    if (!existsSync(join(dir, ".git"))) return;
    const env = this.env;
    if ((await run(["git", "-C", dir, "fetch", "--quiet", "origin", "master"], dir, env, 60_000)).code !== 0) return;
    if ((await run(["git", "-C", dir, "status", "--porcelain", "--untracked-files=no"], dir, env)).stdout.trim() !== "") return;
    const head = (await run(["git", "-C", dir, "rev-parse", "HEAD", "origin/master"], dir, env)).stdout.trim().split(/\r?\n/);
    if (head.length === 2 && head[0] === head[1]) return; // already at origin/master: nothing to merge
    await run(["git", "-C", dir, "merge", "--ff-only", "--quiet", "origin/master"], dir, env);
  }

  private async scriptPath(): Promise<string> {
    const blocked = (this.options.minikubeKey ?? new WindowsMinikubeKey(homedir())).problem();
    if (blocked !== null) throw new Error(blocked);
    await this.refreshCheckout();
    const dir = this.options.config.dir;
    const path = join(dir, SCRIPT);
    if (existsSync(path)) return path;
    if (!existsSync(dir)) {
      throw new Error(`There is no agent-sandbox checkout at ${dir}. Clone barnuri/agent-sandbox there, or write the path of the checkout into ${INSTALLER_DIR_FILE} in the orch home (or set ${INSTALLER_DIR_ENV}).`);
    }
    throw new Error(`The agent-sandbox checkout ${dir} has no ${SCRIPT}. Run: git -C ${dir} pull --ff-only origin master`);
  }

  async plan(): Promise<StackPlan> {
    const path = await this.scriptPath();
    const running = this.readDeployments(); // independent of the plan script: overlap them
    const result = await run([this.options.bun ?? process.execPath, path, "plan", ...this.flags()], this.options.config.dir, this.env, PLAN_TIMEOUT_MS);
    const line = result.stdout.trim().split(/\r?\n/).pop() ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`The plan did not return JSON (exit ${result.code}): ${(result.stderr || result.stdout).trim().slice(-300)}`);
    }
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) throw new Error(String((parsed as { error: unknown }).error));
    const plan = StackPlanSchema.parse(parsed);
    const invalid = plan.rows.filter((row) => row.state !== "current" && row.runningRef !== "" && !IMMUTABLE_TAG.test(row.runningRef.slice(row.runningRef.lastIndexOf(":") + 1)));
    if (invalid.length > 0) plan.drift = [...(plan.drift ?? []), ...invalid.map((row) => ({ kind: "image" as const, actual: row.runningRef, desired: `immutable sha tag of ${row.masterSha ?? "master"}`, action: `Rebuild ${row.id} from verified origin/master and replace ${row.runningRef}.` }))];
    if ((plan.imagesVerified === false) || invalid.length > 0) plan.imagesVerified = false;
    const deployments = await running;
    return deployments === null ? plan : reconcilePlan(plan, readRunningRefs(deployments));
  }

  private async readDeployments(): Promise<DeploymentList | null> {
    const get = ["--context", "minikube", "-n", "agent-system", "get", "deploy", "-o", "json"];
    // Windows has no standalone kubectl: minikube ships one.
    for (const argv of [["kubectl", ...get], ["minikube", "kubectl", "--", ...get]]) {
      try {
        const out = await run(argv, this.options.config.dir, this.env, 30_000);
        if (out.code === 0) return JSON.parse(out.stdout) as DeploymentList;
      } catch {
        // try the next command
      }
    }
    return null;
  }

  async apply(args: ApplyArgs, onEvent: (event: ScriptEvent) => void): Promise<{ code: number; stderr: string }> {
    const path = await this.scriptPath();
    const argv = [this.options.bun ?? process.execPath, path, "apply", ...this.flags(), ...(args.confirmRunningTasks ? ["--confirm-running-tasks"] : []), ...(args.images === undefined ? [] : ["--only", args.images.join(",")])];
    const secret = readGithubToken(this.options.config.tokenFile);
    const clean = (event: ScriptEvent): ScriptEvent => (secret === "" || event.event !== "log" ? event : { event: "log", line: event.line.split(secret).join("***") });
    const proc = Bun.spawn(argv, { cwd: this.options.config.dir, env: this.env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const decoder = new TextDecoder();
    let rest = "";
    const reading = (async () => {
      for await (const chunk of proc.stdout) {
        rest += decoder.decode(chunk, { stream: true });
        const parts = rest.split(/\r?\n/);
        rest = parts.pop() ?? "";
        for (const part of parts) forward(part, (event) => onEvent(clean(event)));
      }
      if (rest !== "") forward(rest, (event) => onEvent(clean(event)));
    })();
    const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited, reading]).then(([text, exit]) => [text, exit] as const);
    return { code, stderr: stderr.trim().slice(-500) };
  }
}

function forward(line: string, onEvent: (event: ScriptEvent) => void): void {
  try {
    const event = JSON.parse(line) as ScriptEvent;
    if (event.event === "step" || event.event === "log" || event.event === "result") onEvent(event);
  } catch {
    onEvent({ event: "log", line });
  }
}
