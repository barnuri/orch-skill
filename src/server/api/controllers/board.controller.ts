import { Controller, Get, Param, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";
import { ErrorDto } from "../../../shared/dto/common";
import { RunIdParamsDto, RunNodeParamsDto } from "../../../shared/dto/runs";
import { boardCards, boardCardsForRun, nodeTrace } from "../../runs/board-reader";
import { jsonResponse, notFound } from "../../http/responses";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";

/** Read-only board data: cards of run nodes and the lazy trace of one node. */
const Cards = z.object({ generated_at: z.string(), cards: z.array(z.looseObject({ id: z.string(), column: z.string() })) });
const Trace = z.looseObject({ run_id: z.string(), node: z.string(), handoff: z.string().nullable() });

@Controller({ path: "/api", tags: ["runs"] })
export class BoardController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/board", { summary: "Board cards of many runs", description: "`scope=active` (default) or `all` (runs started in the last `days`, default 7). PR state comes from cached overviews only." })
  @ResponseSchema(Cards, { description: "Cards." })
  board(c: ApiContext): Response {
    const scope = c.req.query("scope") === "all" ? "all" : "active";
    const days = Math.min(365, Math.max(1, Number(c.req.query("days") ?? 7) || 7));
    return jsonResponse(200, { generated_at: new Date().toISOString(), cards: boardCards(this.ctx.paths, scope, days) });
  }

  @Get("/runs/{id}/board", { summary: "Board cards of one run", description: "The cards of one run, with the column of each node." })
  @Param(RunIdParamsDto.schema)
  @ResponseSchema(Cards, { description: "Cards." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such run." })
  runBoard(c: ApiContext): Response {
    const id = c.req.param("id") ?? "";
    const cards = boardCardsForRun(this.ctx.paths, id);
    return cards.length === 0 ? notFound() : jsonResponse(200, { generated_at: new Date().toISOString(), cards });
  }

  @Get("/runs/{id}/nodes/{node}/trace", { summary: "Full trace of one node", description: "Handoff (up to 64 KB), result reason, error, attempts and log tail. Loaded when a card opens." })
  @Param(RunNodeParamsDto.schema)
  @ResponseSchema(Trace, { description: "The trace." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such run or node." })
  trace(c: ApiContext): Response {
    const trace = nodeTrace(this.ctx.paths, c.req.param("id") ?? "", c.req.param("node") ?? "");
    return trace === null ? notFound() : jsonResponse(200, trace);
  }
}
