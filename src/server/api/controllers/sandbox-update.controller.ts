import { Body, Controller, Get, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import { AutoUpdateSettingsSchema, AutoUpdateStatusSchema, UpdateInputSchema, UpdateStatusSchema, type AutoUpdateSettings, type UpdateInput } from "../../../shared/dto/sandbox-update";
import { jsonResponse } from "../../http/responses";
import { sharedAutoUpdater, sharedStackUpdater } from "../../sandbox/update/stack-update-registry";
import { UpdateBusyError, type StackUpdateRunner } from "../../sandbox/update/stack-update-runner";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

/**
 * Updates the agent-sandbox stack on this host (orch, llm-hub, dispatcher, worker) to origin/master of
 * each repository. Only the owner reaches it (`sandboxGuard` owner mode), everyone else gets the plain 404.
 * The work runs in the agent-sandbox script `scripts/update-stack.ts`; this controller only starts it
 * and reports its plan and progress.
 */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxUpdateController {
  constructor(private readonly ctx: ServerContext) {}

  private get runner(): StackUpdateRunner {
    return this.ctx.sandboxUpdater ?? sharedStackUpdater(this.ctx.paths.home);
  }

  @Get("/update/status", { summary: "Read the sandbox update state", description: "What each image runs, the commits of master it lacks, the running tasks, the progress of a running update and the update history. Refreshes the plan in the background when it is older than 30 s." })
  @ResponseSchema(UpdateStatusSchema, { description: "Update state and plan." })
  status(): Response {
    return jsonResponse(200, this.runner.statusRefreshing());
  }

  @Post("/update", { summary: "Update the sandbox stack", description: "Rebuilds the images that are behind origin/master, runs helm upgrade and waits for the rollout. Rolls back on a failed rollout. Refuses while tasks run unless `confirmRunningTasks` is true." })
  @Body(UpdateInputSchema)
  @ResponseSchema(UpdateStatusSchema, { status: 202, description: "Update started." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "An update is already running." })
  start(c: ApiContext): Response {
    try {
      return jsonResponse(202, this.runner.start(valid<UpdateInput>(c, "json")));
    } catch (error: unknown) {
      if (error instanceof UpdateBusyError) return jsonResponse(409, { error: error.message });
      throw error;
    }
  }

  @Get("/update/auto", { summary: "Read the auto update", description: "Whether the scheduled update is on, its interval, how many master commits the stack lacks, the last auto update, the next check and the audit tail." })
  @ResponseSchema(AutoUpdateStatusSchema, { description: "Auto update state." })
  auto(): Response {
    return jsonResponse(200, sharedAutoUpdater(this.ctx.paths.home, this.runner).status());
  }

  @Put("/update/auto", { summary: "Change the auto update", description: "Turns the scheduled update on or off and sets its interval in minutes (5 to 1440)." })
  @Body(AutoUpdateSettingsSchema)
  @ResponseSchema(AutoUpdateStatusSchema, { description: "Saved auto update state." })
  saveAuto(c: ApiContext): Response {
    return jsonResponse(200, sharedAutoUpdater(this.ctx.paths.home, this.runner).save(valid<AutoUpdateSettings>(c, "json")));
  }
}
