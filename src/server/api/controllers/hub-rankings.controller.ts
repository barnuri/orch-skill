import { Controller, Get, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { HubRankingsSchema } from "../../../shared/dto/hub-rankings";
import { HubRankingsReader } from "../../hub-rankings/hub-rankings";
import { jsonResponse } from "../../http/responses";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";

@Controller({ path: "/api", tags: ["profiles"] })
export class HubRankingsController {
  private readonly reader: HubRankingsReader;

  constructor(ctx: ServerContext, reader?: HubRankingsReader) {
    this.reader = reader ?? new HubRankingsReader(ctx.paths.home);
  }

  @Get("/hub-rankings", { summary: "llm-hub model rankings", description: "Rank and composite (0..100) of every hub model from the llm-hub `/api/rankings` of this host (LLM_HUB_URL). Cached 10 minutes; `?refresh=1` reads it again. A failed read keeps the last good list." })
  @ResponseSchema(HubRankingsSchema, { description: "Ranks, or the reason none could be read." })
  async get(c: ApiContext): Promise<Response> {
    return jsonResponse(200, await this.reader.read(c.req.query("refresh") === "1"));
  }
}
