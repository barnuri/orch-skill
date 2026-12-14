import { Controller, Get, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { SandboxLlmHubSchema } from "../../../shared/dto/sandbox-llm-hub";
import { jsonResponse } from "../../http/responses";
import type { LlmHubProbe } from "../../sandbox/llm-hub-probe";
import type { ServerContext } from "../../types/server-context";

/** Reports whether the in-cluster llm-hub UI answers on the loopback forward of this host. The UI itself is not proxied. */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxLlmHubController {
  constructor(private readonly ctx: ServerContext, private readonly probe: LlmHubProbe) {}

  @Get("/llm-hub", {
    summary: "Sandbox llm-hub reachability",
    description: "Probes 127.0.0.1:6742 (the autostart's port-forward to the in-cluster llm-hub): ready with the model count, or the exact state and restart command. 404 for a host that is not the sandbox owner.",
  })
  @ResponseSchema(SandboxLlmHubSchema, { description: "Reachability. Always 200 for the owner, down states are data." })
  async get(): Promise<Response> {
    return jsonResponse(200, await this.probe.probe());
  }
}
