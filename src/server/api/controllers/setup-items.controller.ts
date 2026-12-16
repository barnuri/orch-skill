import { Controller, Get, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";
import { jsonResponse } from "../../http/responses";
import { readSetupStates } from "../../setup/setup-status";
import type { ServerContext } from "../../types/server-context";

export const SetupItemsSchema = z.object({
  items: z.array(z.object({ id: z.string(), status: z.enum(["ok", "missing", "unknown"]), detail: z.string(), checked_at: z.string() })),
});

/** Owner-only setup items (keys, logins, host prerequisites) with a status each. Owner only. No value is returned. */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SetupItemsController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/setup-items", { summary: "Owner setup items", description: "Status (ok, missing, unknown) of every key, login and host prerequisite only the owner can supply. A key counts by presence; no value is returned." })
  @ResponseSchema(SetupItemsSchema, { description: "One status per setup item." })
  async list(): Promise<Response> {
    return jsonResponse(200, { items: await readSetupStates(this.ctx.paths.home) });
  }
}
