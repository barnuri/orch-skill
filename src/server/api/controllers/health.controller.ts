import { Body, Controller, Delete, Get, Param, Patch, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto, HealthDto, OkDto } from "../../../shared/dto/common";
import { ChatIdParamsDto } from "../../../shared/dto/chats";
import { DashboardHealthSummaryDto, StatusSourceDto, StatusSourceInputDto, StatusSourcesEnvelopeDto, StatusSourceUpdateDto } from "../../../shared/dto/health";
import type { StatusSourceInput, StatusSourceRegistration } from "../../../shared/types/health";
import { aggregateHealth } from "../../health/aggregate";
import { StatusSourceConflictError, StatusSourceNotFoundError, StatusSourceRegistry, StatusSourceValidationError } from "../../health/status-sources";
import { jsonResponse } from "../../http/responses";
import { healthHandler } from "../../routes/health-route";
import type { RouteHandler } from "../../http/route";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { call, valid } from "./support";

@Controller({ path: "/api", tags: ["health"] })
export class HealthController {
  private readonly health: RouteHandler;
  private readonly sources: StatusSourceRegistry;

  constructor(private readonly ctx: ServerContext) {
    this.health = healthHandler(ctx);
    this.sources = new StatusSourceRegistry(ctx.paths.home);
  }

  @Get("/health", {
    summary: "Server health",
    description: "Answers 200 with the server's pid, state directory and Bun version. The service supervisor and `dispatch.ts` use it to tell a live server from a stale one.",
  })
  @ResponseSchema(HealthDto.schema, { description: "The server is up." })
  getHealth(c: ApiContext): Promise<Response> {
    return call(this.health, c);
  }

  @Get("/health/dashboard", {
    summary: "Aggregate orch health",
    description: "Combines dashboard liveness, harness installation readiness, llm-hub provider quotas and registered external status sources. Remote probes are bounded and failures stay isolated.",
  })
  @ResponseSchema(DashboardHealthSummaryDto.schema, { description: "Current aggregate health." })
  @ResponseSchema(ErrorDto.schema, { status: 500, description: "The server could not read health configuration." })
  async summary(): Promise<Response> {
    try {
      return jsonResponse(200, await aggregateHealth(this.ctx));
    } catch (err: unknown) {
      return jsonResponse(500, { error: err instanceof Error ? err.message : "health summary failed" });
    }
  }

  @Get("/health/sources", {
    summary: "List external status sources",
    description: "Lists dashboard-owned health endpoints. Header values are never returned or stored; only environment variable names are shown.",
  })
  @ResponseSchema(StatusSourcesEnvelopeDto.schema, { description: "Registered sources." })
  listSources(): Response {
    return this.sourceMutation(() => ({ items: this.sources.list() }));
  }

  @Post("/health/sources", {
    summary: "Register an external status source",
    description: "Registers an HTTP endpoint. Credentials come from named environment variables through headers_from_env.",
  })
  @Body(StatusSourceInputDto.schema)
  @ResponseSchema(StatusSourceDto.schema, { status: 201, description: "Registered." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The source id already exists." })
  createSource(c: ApiContext): Response {
    return this.sourceMutation(() => this.sources.create(valid<StatusSourceInput>(c, "json")), 201);
  }

  @Patch("/health/sources/{id}", {
    summary: "Update an external status source",
    description: "Changes a source registration. Omitted fields stay unchanged.",
  })
  @Param(ChatIdParamsDto.schema)
  @Body(StatusSourceUpdateDto.schema)
  @ResponseSchema(StatusSourceDto.schema, { description: "Updated." })
  updateSource(c: ApiContext): Response {
    const input = valid<Partial<Omit<StatusSourceRegistration, "id">>>(c, "json");
    return this.sourceMutation(() => this.sources.update(c.req.param("id") ?? "", input));
  }

  @Delete("/health/sources/{id}", {
    summary: "Remove an external status source",
    description: "Removes one registered external health endpoint.",
  })
  @Param(ChatIdParamsDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Removed." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such source." })
  deleteSource(c: ApiContext): Response {
    return this.sourceMutation(() => { this.sources.remove(c.req.param("id") ?? ""); return { ok: true }; });
  }

  private sourceMutation<T>(work: () => T, status = 200): Response {
    try {
      return jsonResponse(status, work());
    } catch (err: unknown) {
      if (err instanceof StatusSourceNotFoundError) {
        return jsonResponse(404, { error: err.message });
      }
      if (err instanceof StatusSourceConflictError) {
        return jsonResponse(409, { error: err.message });
      }
      if (err instanceof StatusSourceValidationError) {
        return jsonResponse(400, { error: err.message });
      }
      return jsonResponse(500, { error: "status source storage failed" });
    }
  }
}
