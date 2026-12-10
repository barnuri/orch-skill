import { Body, Controller, Delete, Get, Param, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { OkDto } from "../../../shared/dto/common";
import {
  GitHubAppStatusDto,
  GitHubDeviceFlowStartDto,
  GitHubInstallationIdDto,
  GitHubInstallationsEnvelopeDto,
  GitHubManifestCallbackDto,
  GitHubManifestStartDto,
  GitHubOwnerInputDto,
  GitHubRepositoriesEnvelopeDto,
  GitHubRulesetPlanDto,
  GitHubRulesetPlanInputDto,
  GitHubTokenValidationDto,
  GitHubTokenValidationInputDto,
} from "../../../shared/dto/github";
import type { ServerContext } from "../../types/server-context";
import { GitHubClient } from "../../github/client";
import { GitHubService } from "../../github/service";
import { jsonResponse } from "../../http/responses";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const repositoryParams = z.object({ repository_id: z.coerce.number().int().positive() });

@Controller({ path: "/api/github", tags: ["github"] })
export class GitHubController {
  private readonly service: GitHubService;

  constructor(ctx: ServerContext) {
    const publicBaseUrl =
      (ctx.httpsPort ?? 0) > 0
        ? `https://${ctx.hostname}:${ctx.httpsPort}`
        : `http://${ctx.bindHost}:${ctx.port ?? 6724}`;
    this.service = new GitHubService({
      home: ctx.paths.home,
      publicBaseUrl,
      ...(ctx.githubEndpoints === undefined ? {} : { client: new GitHubClient({ endpoints: ctx.githubEndpoints }) }),
    });
  }

  @Post("/token/validate", {
    summary: "Validate GitHub token access",
    description:
      "The server validates the submitted token with request-scoped GitHub probes. The server never saves or returns the token.",
  })
  @Body(GitHubTokenValidationInputDto.schema)
  @ResponseSchema(GitHubTokenValidationDto.schema, { description: "Account, repository, and permission validation." })
  validateToken(c: ApiContext): Promise<Response> {
    const body = valid<{ token: string; repositories: string[] }>(c, "json");
    return this.handle(() => this.service.validateToken(body.token, body.repositories));
  }

  @Get("/app", {
    summary: "Read GitHub App setup state",
    description: "Returns browser-safe App identity and manifest data. Credentials are never returned.",
  })
  @ResponseSchema(GitHubAppStatusDto.schema, { description: "GitHub App state." })
  status(): Promise<Response> {
    return this.handle(() => this.service.status());
  }

  @Post("/app/manifest", {
    summary: "Start the GitHub App manifest flow",
    description: "Builds the least-privileged App manifest and returns the GitHub URL the owner must open.",
  })
  @Body(GitHubOwnerInputDto.schema)
  @ResponseSchema(GitHubManifestStartDto.schema, { description: "Manifest flow URL and payload." })
  startManifest(c: ApiContext): Promise<Response> {
    return this.handle(() => this.service.startManifest(valid<{ owner: string }>(c, "json").owner));
  }

  @Post("/app/callback", {
    summary: "Complete the GitHub App manifest flow",
    description: "Exchanges the one-time GitHub manifest callback code and stores credentials only on the server.",
  })
  @Body(GitHubManifestCallbackDto.schema.optional())
  @ResponseSchema(GitHubAppStatusDto.schema, { description: "Configured App state." })
  async callback(c: ApiContext): Promise<Response> {
    return this.handle(async () => {
      const body = (await c.req.json().catch(() => undefined)) as { code?: string } | undefined;
      const code = c.req.query("code") ?? body?.code;
      if (code === undefined) {
        return jsonResponse(400, { error: "GitHub manifest callback code is required" });
      }
      return this.service.completeManifest(code);
    });
  }

  @Post("/app/device", {
    summary: "Start GitHub user authorization",
    description: "Starts OAuth device authorization and keeps the device code on the server.",
  })
  @ResponseSchema(GitHubDeviceFlowStartDto.schema, { description: "User verification details." })
  async startDevice(): Promise<Response> {
    return this.handle(() => this.service.startUserAuthorization());
  }

  @Post("/app/device/complete", {
    summary: "Complete GitHub user authorization",
    description: "Polls the stored device authorization and saves the resulting user token only on the server.",
  })
  @Body(z.object({ authorization_id: z.uuid() }))
  @ResponseSchema(GitHubAppStatusDto.schema, { description: "Configured App state." })
  async completeDevice(c: ApiContext): Promise<Response> {
    return this.handle(() =>
      this.service.completeUserAuthorization(valid<{ authorization_id: string }>(c, "json").authorization_id),
    );
  }

  @Get("/installations", {
    summary: "List GitHub App installations",
    description: "Lists installations visible to the server-stored user token.",
  })
  @ResponseSchema(GitHubInstallationsEnvelopeDto.schema, { description: "Installations." })
  async installations(): Promise<Response> {
    return this.handle(async () => ({ items: await this.service.installations() }));
  }

  @Get("/installations/{installation_id}/repositories", {
    summary: "List installation repositories",
    description: "Lists available and selected repositories with branch ruleset state.",
  })
  @Param(GitHubInstallationIdDto.schema)
  @ResponseSchema(GitHubRepositoriesEnvelopeDto.schema, { description: "Repositories." })
  async repositories(c: ApiContext): Promise<Response> {
    return this.handle(() => this.service.repositories(Number(c.req.param("installation_id"))));
  }

  @Put("/installations/{installation_id}/repositories/{repository_id}", {
    summary: "Add a repository to an installation",
    description: "Adds one repository using the server-stored user token.",
  })
  @Param(GitHubInstallationIdDto.schema.merge(repositoryParams))
  @ResponseSchema(OkDto.schema, { description: "Added." })
  async addRepository(c: ApiContext): Promise<Response> {
    return this.handle(async () => {
      await this.service.addRepository(Number(c.req.param("installation_id")), Number(c.req.param("repository_id")));
      return { ok: true };
    });
  }

  @Delete("/installations/{installation_id}/repositories/{repository_id}", {
    summary: "Remove a repository from an installation",
    description: "Removes one repository using the server-stored user token.",
  })
  @Param(GitHubInstallationIdDto.schema.merge(repositoryParams))
  @ResponseSchema(OkDto.schema, { description: "Removed." })
  async removeRepository(c: ApiContext): Promise<Response> {
    return this.handle(async () => {
      await this.service.removeRepository(Number(c.req.param("installation_id")), Number(c.req.param("repository_id")));
      return { ok: true };
    });
  }

  @Post("/rulesets/plan", {
    summary: "Plan repository ruleset application",
    description:
      "Returns a ruleset and ghx commands. The GitHub App cannot apply the ruleset and has no merge permission.",
  })
  @Body(GitHubRulesetPlanInputDto.schema)
  @ResponseSchema(GitHubRulesetPlanDto.schema, { description: "Ruleset apply plan." })
  plan(c: ApiContext): Promise<Response> {
    return this.handle(() => {
      const body = valid<{ owner: string; repo: string; default_branch: string }>(c, "json");
      return this.service.rulesetPlan(body.owner, body.repo, body.default_branch);
    });
  }

  private async handle(work: () => unknown | Promise<unknown>, status = 200): Promise<Response> {
    try {
      return jsonResponse(status, await work());
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "GitHub request failed";
      if (message.includes("not configured") || message.includes("Authorize")) {
        return jsonResponse(409, { error: message });
      }
      return jsonResponse(502, { error: "GitHub request failed" });
    }
  }
}
