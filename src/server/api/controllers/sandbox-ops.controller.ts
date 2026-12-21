import { Body, Controller, Get, Param, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import { SandboxChildParamsSchema, SandboxHostUpdateInputSchema, SandboxRestartInputSchema, SandboxOpsLogSchema, SandboxRolloutInputSchema, SandboxRolloutParamsSchema, SandboxTaskIdParamsSchema } from "../../../shared/dto/sandbox";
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

  @Get("/asks", { summary: "Open self-detect asks", description: "Deduped open asks from the self-detector (latest per finding, resolved ones dropped, newest 10). Query: cap=N." })
  @ResponseSchema(SandboxOpsLogSchema, { description: "asks, open, suppressed, resolvedOrDuplicate, cap." })
  asks(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/asks${query(c)}`);
  }

  @Get("/findings", { summary: "Self-detect findings", description: "The latest sweep report: checks, findings and heartbeat." })
  @ResponseSchema(SandboxOpsLogSchema, { description: "The sweep report." })
  findings(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/findings");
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

  @Get("/ops/status", { summary: "PC sandbox status", description: "Image tag of every deployment in agent-system, pod phases and restarts, llm-hub health, host orch commit, whether port 6724 serves, disk free on E: and D:." })
  @ResponseSchema(SandboxOpsLogSchema, { description: "cluster, llmHub, host." })
  status(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/ops/status");
  }

  @Post("/ops/host-orch/update", { summary: "Update the Windows host orch", description: "Needs X-Ops-Admin-Token. Body {commit?}: default origin/master. The host rollout-agent runs git fetch, checkout and deploy --skip-checks. Poll GET /ops/rollout/{id}." })
  @Body(SandboxHostUpdateInputSchema)
  @ResponseSchema(SandboxOpsLogSchema, { status: 202, description: "The queued job." })
  hostOrchUpdate(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/ops/host-orch/update", valid(c, "json"));
  }

  @Post("/ops/restart", { summary: "Restart a sandbox component", description: "Needs X-Ops-Admin-Token. component: dispatcher, llm-hub or orch-sidecar." })
  @Body(SandboxRestartInputSchema)
  @ResponseSchema(SandboxOpsLogSchema, { status: 202, description: "Restart requested." })
  restart(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/ops/restart", valid(c, "json"));
  }

  @Get("/tasks/{id}/workspace", { summary: "Live worker workspace", description: "git status --short, diff --stat and the last 3 commits of /workspace/repo and of the task WIP branch." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SandboxOpsLogSchema, { description: "repo and wip." })
  workspace(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/tasks/${encodeURIComponent(valid<{ id: string }>(c, "param").id)}/workspace`);
  }

  @Get("/tasks/{id}/raw", { summary: "Raw task row and events", description: "Store row, event table and attempts, secrets redacted." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SandboxOpsLogSchema, { description: "task, events, attempts." })
  raw(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/tasks/${encodeURIComponent(valid<{ id: string }>(c, "param").id)}/raw`);
  }

  @Post("/tasks/{id}/children/{source}/retry", { summary: "Retry one matrix child", description: "Needs X-Ops-Admin-Token." })
  @Param(SandboxChildParamsSchema)
  @ResponseSchema(SandboxOpsLogSchema, { description: "The child state." })
  retryChild(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", this.childPath(c, "retry"));
  }

  @Post("/tasks/{id}/children/{source}/cancel", { summary: "Cancel one matrix child", description: "Needs X-Ops-Admin-Token." })
  @Param(SandboxChildParamsSchema)
  @ResponseSchema(SandboxOpsLogSchema, { description: "The child state." })
  cancelChild(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", this.childPath(c, "cancel"));
  }

  private childPath(c: ApiContext, action: string): string {
    const p = valid<{ id: string; source: string }>(c, "param");
    return `/tasks/${encodeURIComponent(p.id)}/children/${encodeURIComponent(p.source)}/${action}`;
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
