import { Body, Controller, Get, Post, Put, Query, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import {
  AutoMergeAuditSchema,
  AutoMergePatternInputSchema,
  AutoMergePolicySchema,
  AutoMergeRevertInputSchema,
  AutoMergeRevertSchema,
  AutoMergeRuleInputSchema,
  AutoMergeSettingsInputSchema,
  AutoMergeTokenSchema,
  AutoMergeViewSchema,
} from "../../../shared/dto/sandbox";
import { forwardToDispatcher } from "../../sandbox/proxy";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const NOT_CONFIGURED = "No agent-sandbox status source or token on this server.";
const RepoQuerySchema = z.object({ repo: z.string().max(200).optional() });

/** Policy-gated auto-merge of the sandbox's own PRs. The policy and the token stay on the dispatcher. Owner only. */
@Controller({ path: "/api/sandbox/automerge", tags: ["sandbox"] })
export class SandboxAutoMergeController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/", { summary: "Auto-merge policy", description: "The global switch, the kill switch, the repo rules and the effective policy of each repo." })
  @ResponseSchema(AutoMergeViewSchema, { description: "The policy." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  view(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/automerge");
  }

  @Put("/", { summary: "Change the auto-merge settings", description: "Global allow or deny, size caps, merge method and rate limits. Audited." })
  @Body(AutoMergeSettingsInputSchema)
  @ResponseSchema(AutoMergeViewSchema, { description: "The policy after the change." })
  update(c: ApiContext): Promise<Response> {
    return this.forward(c, "PUT", "/automerge", valid(c, "json"));
  }

  @Post("/rule", { summary: "Set a repo rule", description: "inherit, allow or deny for a repo or a pattern. Audited." })
  @Body(AutoMergeRuleInputSchema)
  @ResponseSchema(AutoMergeViewSchema, { description: "The policy after the change." })
  rule(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/automerge/rule", valid(c, "json"));
  }

  @Post("/rule/remove", { summary: "Remove a repo rule", description: "Audited." })
  @Body(AutoMergePatternInputSchema)
  @ResponseSchema(AutoMergeViewSchema, { description: "The policy after the change." })
  removeRule(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/automerge/rule/remove", valid(c, "json"));
  }

  @Post("/stop", { summary: "Stop all auto-merge now", description: "The kill switch. Nothing merges, also no waiting PR, until resumed." })
  @ResponseSchema(AutoMergeViewSchema, { description: "The policy after the change." })
  stop(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/automerge/stop", {});
  }

  @Post("/resume", { summary: "Resume auto-merge", description: "Turns the kill switch off. The policy applies again." })
  @ResponseSchema(AutoMergeViewSchema, { description: "The policy after the change." })
  resume(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/automerge/resume", {});
  }

  @Get("/audit", { summary: "Auto-merge audit", description: "Who changed what and when, and every merge, refusal and revert." })
  @ResponseSchema(AutoMergeAuditSchema, { description: "Newest first." })
  audit(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/automerge/audit");
  }

  @Get("/token", { summary: "Can the token merge?", description: "Probes the token's permission on the repos. A warning says what to fix." })
  @Query(RepoQuerySchema)
  @ResponseSchema(AutoMergeTokenSchema, { description: "The probe result." })
  token(c: ApiContext): Promise<Response> {
    const { repo } = valid<{ repo?: string }>(c, "query");
    return this.forward(c, "GET", `/automerge/token${repo === undefined ? "" : `?repo=${encodeURIComponent(repo)}`}`);
  }

  @Get("/preview", { summary: "Effective policy of one repo", description: "What the policy does for a repo, and which rule decided." })
  @Query(RepoQuerySchema)
  @ResponseSchema(AutoMergePolicySchema, { description: "The effective policy." })
  preview(c: ApiContext): Promise<Response> {
    const { repo } = valid<{ repo?: string }>(c, "query");
    return this.forward(c, "GET", `/automerge/preview?repo=${encodeURIComponent(repo ?? "")}`);
  }

  @Post("/revert", { summary: "Revert an auto-merged PR", description: "Opens a revert pull request. Never a force-push." })
  @Body(AutoMergeRevertInputSchema)
  @ResponseSchema(AutoMergeRevertSchema, { description: "The merge record with the revert PR." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The PR was not auto-merged." })
  revert(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/automerge/revert", valid(c, "json"));
  }

  private forward(c: ApiContext, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Response> {
    return forwardToDispatcher({ home: this.ctx.paths.home, method, path, ...(body === undefined ? {} : { body }), signal: c.req.raw.signal });
  }
}
