import { Body, Controller, Get, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import { UpdateInputSchema, UpdateStatusSchema, type UpdateInput } from "../../../shared/dto/sandbox-update";
import { jsonResponse } from "../../http/responses";
import { sharedStackUpdater } from "../../sandbox/update/stack-update-registry";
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
}
