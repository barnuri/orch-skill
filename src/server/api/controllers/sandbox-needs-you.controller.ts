import { Body, Controller, Get, Param, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import {
  SandboxDismissFailedInputSchema,
  SandboxDismissFailedResultSchema,
  SandboxDismissInputSchema,
  SandboxTaskIdParamsSchema,
  SandboxTaskSchema,
  SandboxTestReposInputSchema,
  SandboxTestReposSchema,
} from "../../../shared/dto/sandbox";
import { forwardToDispatcher } from "../../sandbox/proxy";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const NOT_CONFIGURED = "No agent-sandbox status source or token on this server.";

/**
 * What counts toward Needs you: the test-repo patterns and the Dismiss action for failed tasks.
 * The dispatcher stores both. Only the owner reaches it (`sandboxGuard` owner mode).
 */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxNeedsYouController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/test-repos", { summary: "Read the test repos", description: "Patterns such as barnuri/agent-sandbox-scratch*. Pull requests and failed tasks of these repos never count toward Needs you or the Overview stats." })
  @ResponseSchema(SandboxTestReposSchema, { description: "The patterns in force, the suggestion and the matching known repos." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  testRepos(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/test-repos");
  }

  @Put("/test-repos", { summary: "Save the test repos", description: "Replaces the patterns. An empty list turns the feature off." })
  @Body(SandboxTestReposInputSchema)
  @ResponseSchema(SandboxTestReposSchema, { description: "The patterns after the change." })
  saveTestRepos(c: ApiContext): Promise<Response> {
    return this.forward(c, "PUT", "/test-repos", valid(c, "json"));
  }

  @Post("/tasks/dismiss-failed", { summary: "Dismiss old failed tasks", description: "Hides every failed task last updated at least N days ago from Needs you. The tasks stay in Tasks." })
  @Body(SandboxDismissFailedInputSchema)
  @ResponseSchema(SandboxDismissFailedResultSchema, { description: "How many tasks were dismissed." })
  dismissFailed(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/tasks/dismiss-failed", valid(c, "json"));
  }

  @Post("/tasks/{id}/dismiss", { summary: "Dismiss a failed task", description: "Hides the failed task from Needs you. It stays in Tasks under the Dismissed filter." })
  @Param(SandboxTaskIdParamsSchema)
  @Body(SandboxDismissInputSchema)
  @ResponseSchema(SandboxTaskSchema, { description: "The task after the dismiss." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The task did not fail." })
  dismiss(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/tasks/${encodeURIComponent(valid<{ id: string }>(c, "param").id)}/dismiss`, valid(c, "json"));
  }

  @Post("/tasks/{id}/undismiss", { summary: "Undo a dismiss", description: "Brings the failed task back to Needs you." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SandboxTaskSchema, { description: "The task after the undo." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The task is not dismissed." })
  undismiss(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/tasks/${encodeURIComponent(valid<{ id: string }>(c, "param").id)}/undismiss`);
  }

  private forward(c: ApiContext, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Response> {
    return forwardToDispatcher({ home: this.ctx.paths.home, method, path, ...(body === undefined ? {} : { body }), signal: c.req.raw.signal });
  }
}
