import { Controller, Get, Param, Response as ResponseSchema } from "@barnuri/hono-decorators";

import type { RouteHandler } from "../../http/route";
import { readRunRetroHandler } from "../../runs/retro-route";
import type { ServerContext } from "../../types/server-context";
import { ErrorDto } from "../../../shared/dto/common";
import { RunRetroDto } from "../../../shared/dto/run-retro";
import { RunIdParamsDto } from "../../../shared/dto/runs";
import type { ApiContext } from "../pipeline";
import { call } from "./support";

@Controller({ path: "/api", tags: ["runs"] })
export class RunRetroController {
  private readonly handler: RouteHandler;

  constructor(ctx: ServerContext) {
    this.handler = readRunRetroHandler(ctx);
  }

  @Get("/runs/{id}/retro", {
    summary: "A run's retro",
    description:
      "The deterministic retro of one run (the same data as `dispatch.ts run retro <run> --json` and `<run>/retro.json`): timeline, idle intervals with causes, waste, quality, cost and findings T1.. with fixes. Built from the run files on each call; nothing is written. Answers 404 for an unknown run.",
  })
  @Param(RunIdParamsDto.schema)
  @ResponseSchema(RunRetroDto.schema, { description: "The retro." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such run." })
  getRunRetro(c: ApiContext): Promise<Response> {
    return call(this.handler, c);
  }
}
