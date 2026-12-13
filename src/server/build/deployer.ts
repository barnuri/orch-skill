import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { existsSync } from "node:fs";

import { deployDir } from "./deploy-status";
import { REPO_ROOT } from "./restart";

export type DeployRequestOutcome = { kind: "accepted" } | { kind: "already" } | { kind: "not_deployed" };

export class Deployer {
  private requested = false;

  constructor(private readonly home: string) {}

  request(skipChecks = false): DeployRequestOutcome {
    if (this.requested || existsSync(join(deployDir(this.home), "lock.d"))) {
      return { kind: "already" };
    }
    if (!existsSync(join(deployDir(this.home), "current.json"))) {
      return { kind: "not_deployed" };
    }
    this.requested = true;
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
