import { Body, Controller, Delete, Get, Param, Patch, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import { FreeKeyDisableInputSchema, FreeKeyInputSchema, FreeKeysSchema, FreeKeySavedSchema, type FreeKeyDisableInput, type FreeKeyInput } from "../../../shared/dto/sandbox-free-keys";
import { isFreeKeyProviderId, MAX_KEYS_PER_PROVIDER } from "../../../shared/free-key-providers";
import { jsonResponse } from "../../http/responses";
import { KeyNotFoundError, KeySlotsFullError, MissingAccountIdError, NoKeyNeededError, type FreeKeysService } from "../../sandbox/free-keys/free-keys-service";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const PROVIDER_PARAMS = z.object({ provider: z.string() });
const SLOT_PARAMS = z.object({ provider: z.string(), slot: z.coerce.number().int().min(1).max(MAX_KEYS_PER_PROVIDER) });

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

  @Put("/free-keys/{provider}", { summary: "Save a free model key", description: "Writes `<provider>-api-key` or `-2` to `-5` (the given `slot`, else the first free one, mode 600) into the secrets directory, updates the Secret llm-hub-provider-keys, starts a restart of only the in-cluster llm-hub and returns the states read right after. Poll GET until the new pod answers. The key is never echoed." })
  @Param(PROVIDER_PARAMS)
  @Body(FreeKeyInputSchema)
  @ResponseSchema(FreeKeySavedSchema, { description: "Each step's result. A failed cluster step names the cause in `error`; the key file stays." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown provider, a provider that needs no key, a missing account id, or all 5 slots used." })
  async save(c: ApiContext): Promise<Response> {
    const { provider } = valid<{ provider: string }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(400, { error: "unknown provider" });
    try {
      return jsonResponse(200, await this.service.save(provider, valid<FreeKeyInput>(c, "json")));
    } catch (error: unknown) {
      if (error instanceof NoKeyNeededError || error instanceof MissingAccountIdError || error instanceof KeySlotsFullError) return jsonResponse(400, { error: error.message });
      throw error;
    }
  }

  @Delete("/free-keys/{provider}/{slot}", { summary: "Remove a free model key", description: "Deletes the key of that slot from the secrets directory and the Secret, then starts a restart of only the in-cluster llm-hub." })
  @Param(SLOT_PARAMS)
  @ResponseSchema(FreeKeySavedSchema, { description: "Each step's result." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "Unknown provider or an empty slot." })
  async remove(c: ApiContext): Promise<Response> {
    const { provider, slot } = valid<{ provider: string; slot: number }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(404, { error: "unknown provider" });
    return this.keyed(() => this.service.remove(provider, slot));
  }

  @Patch("/free-keys/{provider}/{slot}", { summary: "Disable or enable a free model key", description: "A disabled key stays on this host (last 4 characters shown) and leaves the Secret, so llm-hub stops using it. Enabling puts it back." })
  @Param(SLOT_PARAMS)
  @Body(FreeKeyDisableInputSchema)
  @ResponseSchema(FreeKeySavedSchema, { description: "Each step's result." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "Unknown provider, or no key in that state in that slot." })
  async disable(c: ApiContext): Promise<Response> {
    const { provider, slot } = valid<{ provider: string; slot: number }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(404, { error: "unknown provider" });
    const { disabled } = valid<FreeKeyDisableInput>(c, "json");
    return this.keyed(() => this.service.setDisabled(provider, slot, disabled));
  }

  private async keyed(run: () => Promise<unknown>): Promise<Response> {
    try {
      return jsonResponse(200, await run());
    } catch (error: unknown) {
      if (error instanceof KeyNotFoundError || error instanceof NoKeyNeededError) return jsonResponse(404, { error: error.message });
      throw error;
    }
  }
}
