import type { RouteHandler } from "../http/route";
import { jsonResponse, notFound } from "../http/responses";
import { buildRetroFor, retroNext } from "../../../skills/orch/core/commands/retro.ts";
import { renderRetroMd } from "../../../skills/orch/core/runs/retro.ts";
import { readRun } from "./runs-reader";
import type { ServerContext } from "../types/server-context";

/** `GET /api/runs/{id}/retro`: the run retro built in-process from the run files (a read: nothing is written). 404 for an unknown run. */
export function readRunRetroHandler(ctx: ServerContext): RouteHandler {
  return async (_req: Request, params: Readonly<Record<string, string>>): Promise<Response> => {
    const id = params.id ?? "";
    if (readRun(ctx.paths, id).kind === "missing") return notFound();
    const retro = buildRetroFor(ctx.paths.home, id);
    if (retro === null) return notFound();
    const next = retroNext(ctx.paths.home, id);
    return jsonResponse(200, { retro, markdown: renderRetroMd(retro, next), next });
  };
}
