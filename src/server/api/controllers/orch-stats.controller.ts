import { Controller, Get, Query, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { OrchStatsQuerySchema, OrchStatsSchema } from "../../../shared/dto/orch-stats";
import { jsonResponse } from "../../http/responses";
import { orchStats } from "../../stats/orch-stats";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

@Controller({ path: "/api", tags: ["stats"] })
export class OrchStatsController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/stats", { summary: "Orch run stats", description: "Finished nodes of normal orch runs (done or covered vs error), per model, harness/profile and node kind: success rate, failure causes, median and p90 duration, tokens and cost where recorded. `since` is an ISO time." })
  @Query(OrchStatsQuerySchema)
  @ResponseSchema(OrchStatsSchema, { description: "The stats view." })
  stats(c: ApiContext): Promise<Response> {
    const { since } = valid<{ since?: string }>(c, "query");
    return Promise.resolve(jsonResponse(200, orchStats(this.ctx.paths.home, since ?? null)));
  }
}
