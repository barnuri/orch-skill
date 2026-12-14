import { Body, Controller, Get, Param, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import { FreeKeyInputSchema, FreeKeysSchema, FreeKeySavedSchema, type FreeKeyInput } from "../../../shared/dto/sandbox-free-keys";
import { isFreeKeyProviderId } from "../../../shared/free-key-providers";
import { jsonResponse } from "../../http/responses";
import { MissingAccountIdError, NoKeyNeededError, type FreeKeysService } from "../../sandbox/free-keys/free-keys-service";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const PROVIDER_PARAMS = z.object({ provider: z.string() });

/**
 * Free model keys of this host. Only the owner reaches it (`sandboxGuard` owner mode), everyone else gets the
 * plain 404. A key is written to the secrets directory and the in-cluster Secret and is never returned or logged.
 */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxFreeKeysController {
  constructor(private readonly service: FreeKeysService) {}

  @Get("/free-keys", { summary: "Free model keys", description: "One row per free provider with the state llm-hub reports in /api/free/status. No key is ever returned." })
  @ResponseSchema(FreeKeysSchema, { description: "Provider rows. Always 200 for the owner: an unreachable hub is `hub: down` with `unknown` states." })
  async rows(): Promise<Response> {
    return jsonResponse(200, await this.service.list());
  }

  @Put("/free-keys/{provider}", { summary: "Save a free model key", description: "Writes `<provider>-api-key` (mode 600) into the secrets directory, updates the Secret llm-hub-provider-keys, starts a restart of only the in-cluster llm-hub and returns the states read right after. Poll GET until the new pod answers. The key is never echoed." })
  @Param(PROVIDER_PARAMS)
  @Body(FreeKeyInputSchema)
  @ResponseSchema(FreeKeySavedSchema, { description: "Each step's result. A failed cluster step names the cause in `error`; the key file stays." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown provider, a provider that needs no key, or a missing account id." })
  async save(c: ApiContext): Promise<Response> {
    const { provider } = valid<{ provider: string }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(400, { error: "unknown provider" });
    try {
      return jsonResponse(200, await this.service.save(provider, valid<FreeKeyInput>(c, "json")));
    } catch (error: unknown) {
      if (error instanceof NoKeyNeededError || error instanceof MissingAccountIdError) return jsonResponse(400, { error: error.message });
      throw error;
    }
  }
}
