import { Body, Controller, Delete, Get, Param, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import { RankingExportInputSchema, RankingKeyInputSchema, RankingRefreshSchema, RankingSavedSchema, RankingSchema, RankingTestSchema, type RankingExportInput, type RankingKeyInput } from "../../../shared/dto/sandbox-ranking";
import { jsonResponse } from "../../http/responses";
import { BadExportError, NotStoredSourceError, UnknownSourceError, type RankingService } from "../../sandbox/ranking/ranking-service";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const ID_PARAMS = z.object({ source: z.string() });
const CLIENT_ERRORS = [UnknownSourceError, NotStoredSourceError, BadExportError];

/** Ranking data of this host. Owner only (`sandboxGuard` owner mode). A key or export is stored on this host and never returned. */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxRankingController {
  constructor(private readonly service: RankingService) {}

  @Get("/ranking", { summary: "Ranking data", description: "One row per ranking source with status, last fetch, models matched and licence, plus the refresh state." })
  @ResponseSchema(RankingSchema, { description: "Rows and refresh state. No key is returned." })
  async rows(): Promise<Response> {
    return jsonResponse(200, await this.service.list());
  }

  @Post("/ranking/refresh", { summary: "Refresh rankings now", description: "Starts the fetch and the push to llm-hub. Returns at once: poll GET for `refresh`." })
  @ResponseSchema(RankingRefreshSchema, { status: 202, description: "The refresh started." })
  async refresh(): Promise<Response> {
    return jsonResponse(202, this.service.startRefresh());
  }

  @Put("/ranking/{source}/key", { summary: "Save a ranking source key", description: "Writes the key to the secrets directory (mode 600). Never echoed." })
  @Param(ID_PARAMS)
  @Body(RankingKeyInputSchema)
  @ResponseSchema(RankingSavedSchema, { description: "Saved." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown source or a source without a key." })
  async saveKey(c: ApiContext): Promise<Response> {
    const { source: id } = valid<{ source: string }>(c, "param");
    try {
      return jsonResponse(200, await this.service.saveKey(id, valid<RankingKeyInput>(c, "json").key));
    } catch (error: unknown) {
      return clientError(error);
    }
  }

  @Put("/ranking/{source}/export", { summary: "Save a ranking export", description: "Stores a pasted or uploaded export in the secrets directory after parsing it." })
  @Param(ID_PARAMS)
  @Body(RankingExportInputSchema)
  @ResponseSchema(RankingSavedSchema, { description: "Saved, with the rows read." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown source or an unreadable export." })
  async saveExport(c: ApiContext): Promise<Response> {
    const { source: id } = valid<{ source: string }>(c, "param");
    try {
      return jsonResponse(200, await this.service.saveExport(id, valid<RankingExportInput>(c, "json").text));
    } catch (error: unknown) {
      return clientError(error);
    }
  }

  @Delete("/ranking/{source}/stored", { summary: "Remove a stored key or export", description: "Deletes the file from the secrets directory." })
  @Param(ID_PARAMS)
  @ResponseSchema(RankingSavedSchema, { description: "Removed." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown source or nothing stored." })
  async removeStored(c: ApiContext): Promise<Response> {
    const { source: id } = valid<{ source: string }>(c, "param");
    try {
      return jsonResponse(200, await this.service.removeStored(id));
    } catch (error: unknown) {
      return clientError(error);
    }
  }

  @Post("/ranking/{source}/test", { summary: "Test a ranking source", description: "One small request to the source. Always 200: a failure is a state with the fix in `message`." })
  @Param(ID_PARAMS)
  @ResponseSchema(RankingTestSchema, { description: "The test result." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown source." })
  async test(c: ApiContext): Promise<Response> {
    const { source: id } = valid<{ source: string }>(c, "param");
    try {
      return jsonResponse(200, await this.service.test(id));
    } catch (error: unknown) {
      return clientError(error);
    }
  }
}

function clientError(error: unknown): Response {
  if (error instanceof Error && CLIENT_ERRORS.some((type) => error instanceof type)) return jsonResponse(400, { error: error.message });
  throw error;
}
