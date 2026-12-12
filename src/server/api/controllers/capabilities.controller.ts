import { Controller, Get, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { CapabilitiesDto } from "../../../shared/dto/capabilities";
import { jsonResponse } from "../../http/responses";
import type { ServerContext } from "../../types/server-context";

@Controller({ path: "/api", tags: ["server"] })
export class CapabilitiesController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/capabilities", {
    summary: "Which optional sections this host shows",
    description: "The server decides. The Sandbox section is true only for the owner of an installed agent-sandbox. Any error answers false.",
  })
  @ResponseSchema(CapabilitiesDto.schema, { description: "Section flags." })
  async get(): Promise<Response> {
    const [sandbox, sandboxInstall] = await Promise.all([this.ctx.sandboxAccess?.visible(), this.ctx.sandboxAccess?.owner()]);
    return jsonResponse(200, { sandbox: sandbox === true, sandboxInstall: sandboxInstall === true });
  }
}
