import { Body, Controller, Get, Post, Put, Query, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import {
  SandboxRepoAccessPageSchema,
  SandboxRepoAccessQuerySchema,
  SandboxRepoAccessSchema,
  SandboxRepoAllowInputSchema,
  SandboxRepoAuditSchema,
  SandboxRepoPatternInputSchema,
  SandboxRepoScopeSchema,
  SandboxRepoScopeUpdateSchema,
} from "../../../shared/dto/sandbox";
import { forwardToDispatcher } from "../../sandbox/proxy";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const NOT_CONFIGURED = "No agent-sandbox status source or token on this server.";

/**
 * Which repositories the sandbox may work on. Reads every repository the dispatcher's GitHub token reaches and changes the
 * allowed set. The token stays on the dispatcher. Only the owner reaches it (`sandboxGuard` owner mode).
 */
@Controller({ path: "/api/sandbox/repos", tags: ["sandbox"] })
export class SandboxRepoAccessController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/accessible", { summary: "Repositories the token reaches", description: "One page of every repository the dispatcher's GitHub token can access, with its data policy and whether tasks and chats may use it. Searchable by name." })
  @Query(SandboxRepoAccessQuerySchema)
  @ResponseSchema(SandboxRepoAccessPageSchema, { description: "One page." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  accessible(c: ApiContext): Promise<Response> {
    const query = valid<Record<string, string | number | undefined>>(c, "query");
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    const suffix = params.toString();
    return this.forward(c, "GET", `/repos/accessible${suffix === "" ? "" : `?${suffix}`}`);
  }

  @Post("/allowed", { summary: "Allow a repository", description: "Lets tasks and chats use a repository the token can reach. Kept on the dispatcher volume, no Helm command needed." })
  @Body(SandboxRepoAllowInputSchema)
  @ResponseSchema(SandboxRepoAccessSchema, { description: "The repository after the change." })
  @ResponseSchema(ErrorDto.schema, { status: 422, description: "The token cannot reach the repository." })
  allow(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/repos/allowed", valid(c, "json"));
  }

  @Post("/allowed/remove", { summary: "Stop allowing a repository", description: "Tasks and chats can no longer use the repository. Running work is not stopped." })
  @Body(SandboxRepoAllowInputSchema)
  @ResponseSchema(SandboxRepoAccessSchema, { description: "The repository after the change." })
  disallow(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/repos/allowed/remove", valid(c, "json"));
  }

  @Get("/scope", { summary: "Repo scope", description: "The repo mode (token or allowlist), the effective count, deny list, allow filter, write-access warning and rate budget." })
  @ResponseSchema(SandboxRepoScopeSchema, { description: "The scope." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  scope(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/repos/scope");
  }

  @Put("/scope", { summary: "Change the repo scope", description: "Sets the mode, the allow filter and the archived, fork and disabled exclusions. Kept on the dispatcher volume." })
  @Body(SandboxRepoScopeUpdateSchema)
  @ResponseSchema(SandboxRepoScopeSchema, { description: "The scope after the change." })
  updateScope(c: ApiContext): Promise<Response> {
    return this.forward(c, "PUT", "/repos/scope", valid(c, "json"));
  }

  @Post("/deny", { summary: "Deny a repository", description: "One click deny. The deny list wins over the token and the allow filter. Patterns with * are accepted." })
  @Body(SandboxRepoPatternInputSchema)
  @ResponseSchema(SandboxRepoScopeSchema, { description: "The scope after the change." })
  deny(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/repos/deny", valid(c, "json"));
  }

  @Post("/deny/remove", { summary: "Remove a deny entry", description: "Takes a repository or pattern off the deny list." })
  @Body(SandboxRepoPatternInputSchema)
  @ResponseSchema(SandboxRepoScopeSchema, { description: "The scope after the change." })
  undeny(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/repos/deny/remove", valid(c, "json"));
  }

  @Post("/refresh", { summary: "Refresh the reachable repos", description: "Re-reads the repository list the token reaches now instead of waiting for the timer." })
  @ResponseSchema(SandboxRepoScopeSchema, { description: "The scope after the refresh." })
  refresh(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/repos/refresh");
  }

  @Get("/audit", { summary: "Repos tasks touched", description: "Every repository a task touched, with the task count, last state and pull requests." })
  @ResponseSchema(SandboxRepoAuditSchema, { description: "The audit list." })
  audit(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/repos/audit");
  }

  private forward(c: ApiContext, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Response> {
    return forwardToDispatcher({ home: this.ctx.paths.home, method, path, ...(body === undefined ? {} : { body }), signal: c.req.raw.signal });
  }
}
