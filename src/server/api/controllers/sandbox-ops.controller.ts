import { Body, Controller, Get, Param, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import { SandboxOpsLogSchema, SandboxRolloutInputSchema, SandboxRolloutParamsSchema, SandboxTaskIdParamsSchema } from "../../../shared/dto/sandbox";
import { forwardToDispatcher } from "../../sandbox/proxy";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const NOT_CONFIGURED = "No agent-sandbox status source or token on this server.";

/** Operate the PC sandbox without SSH: logs, live workers and rollouts. Owner only. The dispatcher redacts secrets. */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxOpsController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/tasks/{id}/logs", { summary: "Logs of one task", description: "Per attempt: the worker pod log tail (live pod or the copy kept when the Job ended), the harness result and error text, and the dispatcher lines that name the task. Query: tail=N." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SandboxOpsLogSchema, { description: "attempts, results and dispatcher_lines." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  taskLogs(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/tasks/${encodeURIComponent(valid<{ id: string }>(c, "param").id)}/logs${query(c)}`);
  }

  @Get("/workers", { summary: "Live worker Jobs", description: "Agent Jobs and pods in agent-workers: task id, source, age, phase, workspace git status count and last commit." })
  @ResponseSchema(SandboxOpsLogSchema, { description: "The workers." })
  workers(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/workers");
  }

  @Get("/logs/dispatcher", { summary: "Dispatcher and orch sidecar logs", description: "Query: since=10m, grep=text, tail=N." })
  @ResponseSchema(SandboxOpsLogSchema, { description: "Log lines per container." })
  dispatcherLog(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/logs/dispatcher${query(c)}`);
  }

  @Post("/ops/rollout", { summary: "Roll out a master commit on the PC", description: "Needs the admin token in the X-Ops-Admin-Token header. 409 while another rollout runs." })
  @Body(SandboxRolloutInputSchema)
  @ResponseSchema(SandboxOpsLogSchema, { status: 202, description: "The queued rollout." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "Another rollout is queued or running." })
  startRollout(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/ops/rollout", valid(c, "json"));
  }

  @Get("/ops/rollout/{id}", { summary: "Rollout status and log", description: "Status queued, running, succeeded or failed, and the redacted log." })
  @Param(SandboxRolloutParamsSchema)
  @ResponseSchema(SandboxOpsLogSchema, { description: "The rollout." })
  rollout(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/ops/rollout/${encodeURIComponent(valid<{ id: string }>(c, "param").id)}`);
  }

  private forward(c: ApiContext, method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
    const admin = c.req.header("x-ops-admin-token");
    return forwardToDispatcher({
      home: this.ctx.paths.home, method, path, ...(body === undefined ? {} : { body }), signal: c.req.raw.signal,
      ...(admin === undefined ? {} : { extraHeaders: { "X-Ops-Admin-Token": admin } }),
    });
  }
}

function query(c: ApiContext): string {
  return new URL(c.req.url).search;
}
