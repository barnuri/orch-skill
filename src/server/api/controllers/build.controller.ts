import { existsSync } from "node:fs";
import { join } from "node:path";

import { Controller, Get, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { BuildInfoDto, DeployHistoryDto, RestartAcceptedDto, RestartRefusedDto } from "../../../shared/dto/build";
import type { BuildInfo } from "../../../shared/types/build-info";
import { BuildService } from "../../build/build-service";
import { readDeployHistory } from "../../build/deploy-history";
import { canSetUpDeploy, DEPLOY_COMMAND, Deployer } from "../../build/deployer";
import { deployDir } from "../../build/deploy-status";
import { MANUAL_COMMAND, REPO_ROOT, RESTART_DELAY_MS, Restarter, SERVICE_COMMAND } from "../../build/restart";
import { chatServiceFor } from "../../chats/service";
import { jsonResponse } from "../../http/responses";
import { listRuns } from "../../runs/runs-reader";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";

const BUSY_TTL_MS = 3000;

@Controller({ path: "/api", tags: ["build"] })
export class BuildController {
  private readonly build: BuildService;
  private readonly restarter: Restarter;
  private readonly deployer: Deployer;
  private busyCache: { at: number; value: BuildInfo["busy"] } | null = null;

  constructor(private readonly ctx: ServerContext) {
    this.build = new BuildService({ root: REPO_ROOT, home: ctx.paths.home });
    this.build.start();
    this.restarter = new Restarter(ctx.paths.home);
    this.deployer = new Deployer(ctx.paths.home);
  }

  private busy(): BuildInfo["busy"] {
    if (this.busyCache !== null && Date.now() - this.busyCache.at < BUSY_TTL_MS) {
      return this.busyCache.value;
    }
    let chats = 0;
    let runs = 0;
    try {
      chats = chatServiceFor(this.ctx).store.listChats({ limit: 100 }).items.filter((c) => c.status === "running").length;
    } catch {
      chats = 0;
    }
    try {
      runs = listRuns(this.ctx.paths).reduce((sum, r) => sum + r.counts.running, 0);
    } catch {
      runs = 0;
    }
    this.busyCache = { at: Date.now(), value: { chats_streaming: chats, runs_running: runs } };
    return this.busyCache.value;
  }

  /** Whether Update now can start: needs a deploy record to follow, and no deploy running. */
  private update(): BuildInfo["update"] {
    if (existsSync(join(deployDir(this.ctx.paths.home), "lock.d"))) {
      return { available: false, reason: "A deploy is running now.", command: null };
    }
    if (!existsSync(join(deployDir(this.ctx.paths.home), "current.json"))) {
      if (canSetUpDeploy(REPO_ROOT)) {
        return { available: true, reason: "This host has no deploy checkout yet. Set up updates runs the first deploy from the running checkout.", setup: true, command: DEPLOY_COMMAND };
      }
      return { available: false, reason: `This host has no deploy yet and its checkout is not a git repo. Run \`${DEPLOY_COMMAND}\` from a git clone of the orch repo on it once.`, command: DEPLOY_COMMAND };
    }
    return { available: true, reason: null, setup: false, command: null };
  }

  @Get("/build", {
    summary: "Does the running server include the latest code?",
    description: "Compares the git HEAD and source files at server start with now. Answers the last result of a background check that runs 60 s after boot and then every 15 minutes (git at nice 19, killed after 20 s, one at a time), so the request never runs git; before the first check it answers the boot HEAD; a failed check keeps the last result, or answers stale false with `error` when there is none. Also reports what a restart would interrupt.",
  })
  @ResponseSchema(BuildInfoDto.schema, { description: "The build state." })
  async getBuild(): Promise<Response> {
    return jsonResponse(200, { ...this.build.current(), update: this.update(), busy: this.busy() });
  }

  @Post("/build/check", {
    summary: "Fetch origin and recheck what the deployed version is missing",
    description: "Runs `git fetch origin` in the server checkout (killed after 20 s), then refreshes the build state and answers it like GET /api/build.",
  })
  @ResponseSchema(BuildInfoDto.schema, { description: "The refreshed build state." })
  @ResponseSchema(RestartRefusedDto.schema, { status: 502, description: "The fetch failed." })
  async check(): Promise<Response> {
    try {
      const core = await this.build.check();
      return jsonResponse(200, { ...core, update: this.update(), busy: this.busy() });
    } catch (err) {
      return jsonResponse(502, { error: `git fetch failed: ${err instanceof Error ? err.message : String(err)}`, command: "git fetch origin" });
    }
  }

  @Get("/build/history", {
    summary: "The last 10 deploy attempts",
    description: "Reads <home>/deploy/history.jsonl, newest first. A failed attempt carries its reason and the GitHub checks page of the sha.",
  })
  @ResponseSchema(DeployHistoryDto.schema, { description: "Deploy attempts." })
  async history(): Promise<Response> {
    return jsonResponse(200, { items: readDeployHistory(this.ctx.paths.home, this.build.current().repo_url) });
  }

  @Post("/build/deploy", {
    summary: "Deploy the latest eligible origin/master commit",
    description: "Starts scripts/deploy.ts detached. `?skip_checks=1` is the owner's opt-in to bypass the GitHub checks gate (local checks still run; history records it). It fetches origin, waits for GitHub checks by returning before any pending deploy, and preserves the current deploy on failure.",
  })
  @ResponseSchema(RestartAcceptedDto.schema, { status: 202, description: "The deploy started." })
  @ResponseSchema(RestartRefusedDto.schema, { status: 409, description: "No existing deploy, or a deploy is already running." })
  async deploy(c: ApiContext): Promise<Response> {
    const outcome = this.deployer.request(c.req.query("skip_checks") === "1");
    if (outcome.kind === "accepted") {
      return jsonResponse(202, { ok: true, restart_in_ms: 0 });
    }
    if (outcome.kind === "already") {
      return jsonResponse(409, { error: "deploy already requested", command: "bun scripts/deploy.ts" });
    }
    return jsonResponse(409, { error: "no current deploy and this checkout is not a git repo", command: DEPLOY_COMMAND });
  }

  @Post("/build/restart", {
    summary: "Restart the service under its supervisor",
    description: "Schedules `scripts/service.ts restart` detached, about 1 s after the response. Answers 409 when the service is not installed or a restart was requested in the last 60 s.",
  })
  @ResponseSchema(RestartAcceptedDto.schema, { status: 202, description: "The restart is scheduled." })
  @ResponseSchema(RestartRefusedDto.schema, { status: 409, description: "Not installed, or already requested." })
  async restart(): Promise<Response> {
    const outcome = await this.restarter.request();
    if (outcome.kind === "accepted") {
      return jsonResponse(202, { ok: true, restart_in_ms: RESTART_DELAY_MS });
    }
    if (outcome.kind === "already") {
      return jsonResponse(409, { error: "restart already requested", command: SERVICE_COMMAND });
    }
    return jsonResponse(409, { error: "service not installed", command: MANUAL_COMMAND });
  }
}
