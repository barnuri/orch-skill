import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { existsSync } from "node:fs";

import { deployDir } from "./deploy-status";
import { REPO_ROOT } from "./restart";

export const DEPLOY_COMMAND = "bun scripts/deploy.ts";

export type DeployRequestOutcome = { kind: "accepted" } | { kind: "already" } | { kind: "not_deployed" };

/** The deploy script clones nothing: it adds a worktree of the running checkout, so setup needs that checkout to be a git repo. */
export function canSetUpDeploy(repoRoot: string): boolean {
  return existsSync(join(repoRoot, ".git"));
}

export class Deployer {
  private requested = false;

  constructor(private readonly home: string, private readonly repoRoot: string = REPO_ROOT) {}

  request(skipChecks = false): DeployRequestOutcome {
    if (this.requested || existsSync(join(deployDir(this.home), "lock.d"))) {
      return { kind: "already" };
    }
    if (!existsSync(join(deployDir(this.home), "current.json")) && !canSetUpDeploy(this.repoRoot)) {
      return { kind: "not_deployed" };
    }
    this.requested = true;
    mkdirSync(deployDir(this.home), { recursive: true });
    const log = join(deployDir(this.home), "manual-update.log");
    const fd = openSync(log, "a");
    const script = process.env["ORCH_DEPLOY_SCRIPT"] ?? join(REPO_ROOT, "scripts", "deploy.ts");
    const child = spawn(process.execPath, [script, ...(skipChecks ? ["--skip-checks"] : [])], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, HARNESS_ORCH_HOME: this.home },
    });
    child.on("exit", () => {
      this.requested = false;
    });
    child.on("error", () => {
      this.requested = false;
    });
    child.unref();
    closeSync(fd);
    return { kind: "accepted" };
  }
}
