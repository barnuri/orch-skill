import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import { FreeKeyImportInputSchema, FreeKeyImportedSchema, FreeKeyInputSchema, FreeKeyOrderInputSchema, FreeKeysSchema, FreeKeySavedSchema, SourceTestsSchema, FreeKeyTestSchema, TaskTestSchema, type FreeKeyImportInput, type FreeKeyInput, type FreeKeyOrderInput } from "../../../shared/dto/sandbox-free-keys";
import { isFreeKeyProviderId } from "../../../shared/free-key-providers";
import { jsonResponse } from "../../http/responses";
import { DuplicateKeyError, KeyLimitError, UnknownKeyError } from "../../sandbox/free-keys/provider-key-store";
import { MissingAccountIdError, NoKeyNeededError, OrderSaveError, type FreeKeysService } from "../../sandbox/free-keys/free-keys-service";
import { NoTaskTestError, TaskTestBusyError } from "../../sandbox/free-keys/task-tests";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const PROVIDER_PARAMS = z.object({ provider: z.string() });
const KEY_PARAMS = z.object({ provider: z.string(), last4: z.string().min(1).max(4) });
const ENABLED_BODY = z.object({ enabled: z.boolean() });
const CLIENT_ERRORS = [NoTaskTestError, OrderSaveError, NoKeyNeededError, MissingAccountIdError, DuplicateKeyError, KeyLimitError, UnknownKeyError];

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

  @Get("/source-tests", { summary: "Last task test per model source", description: "The last task test of each harness or native source, by budget source id (`login:kilo`, `native:<model>`)." })
  @ResponseSchema(SourceTestsSchema, { description: "A map from source id to its last test." })
  async sourceTests(): Promise<Response> {
    return jsonResponse(200, this.service.sourceTests());
  }

  @Post("/source-tests/{source}", { summary: "Run a task test on a harness source", description: "Opens one issue in the public test repository (barnuri/agent-sandbox-scratch) pinned to this source (kilo, cline or an opencode native model). The PR is never merged. Returns at once with status `running`: poll GET /source-tests." })
  @Param(z.object({ source: z.string() }))
  @ResponseSchema(TaskTestSchema, { status: 202, description: "The test started." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "A source without a test." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "Another task test is running." })
  async startSourceTest(c: ApiContext): Promise<Response> {
    const { source } = valid<{ source: string }>(c, "param");
    try {
      return jsonResponse(202, this.service.startSourceTest(source));
    } catch (error: unknown) {
      if (error instanceof TaskTestBusyError) return jsonResponse(409, { error: error.message });
      return clientError(error);
    }
  }

  @Post("/free-keys/import", { summary: "Import many free model keys", description: "Adds the keys of one pasted block with one Secret update and one llm-hub restart. The result lists each line by provider and status. A key is never echoed." })
  @Body(FreeKeyImportInputSchema)
  @ResponseSchema(FreeKeyImportedSchema, { description: "Each step's result plus one status per line." })
  async importKeys(c: ApiContext): Promise<Response> {
    return jsonResponse(200, await this.service.importKeys(valid<FreeKeyImportInput>(c, "json")));
  }

  @Put("/free-keys-order", { summary: "Set the order of the free providers", description: "Saves the order the free groups try providers in, in the llm-hub config." })
  @Body(FreeKeyOrderInputSchema)
  @ResponseSchema(FreeKeysSchema, { description: "The states read after the save." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "The llm-hub refused or does not answer." })
  async setOrder(c: ApiContext): Promise<Response> {
    try {
      return jsonResponse(200, await this.service.setOrder(valid<FreeKeyOrderInput>(c, "json").order));
    } catch (error: unknown) {
      return clientError(error);
    }
  }

  @Post("/free-keys/probe", { summary: "Probe all free models now", description: "Starts a forced probe pass in the llm-hub for every keyed free provider. Returns at once: poll GET /free-keys for `models_verified`." })
  @ResponseSchema(z.object({ started: z.literal(true) }), { status: 202, description: "The pass started." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "The llm-hub refused or does not answer." })
  async probeAll(): Promise<Response> {
    const error = await this.service.probe();
    return error === null ? jsonResponse(202, { started: true }) : jsonResponse(400, { error });
  }

  @Post("/free-keys/{provider}/probe", { summary: "Probe one provider now", description: "Starts a forced probe pass in the llm-hub for this provider." })
  @Param(PROVIDER_PARAMS)
  @ResponseSchema(z.object({ started: z.literal(true) }), { status: 202, description: "The pass started." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown provider, or the llm-hub refused or does not answer." })
  async probeOne(c: ApiContext): Promise<Response> {
    const { provider } = valid<{ provider: string }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(400, { error: "unknown provider" });
    const error = await this.service.probe(provider);
    return error === null ? jsonResponse(202, { started: true }) : jsonResponse(400, { error });
  }

  @Post("/free-keys/{provider}/test", { summary: "Test a free provider", description: "Sends one tiny request through the llm-hub and returns whether it was answered." })
  @Param(PROVIDER_PARAMS)
  @ResponseSchema(FreeKeyTestSchema, { description: "Always 200: a failure is `ok: false` with the fix in `message`." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown provider." })
  async test(c: ApiContext): Promise<Response> {
    const { provider } = valid<{ provider: string }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(400, { error: "unknown provider" });
    return jsonResponse(200, await this.service.test(provider));
  }

  @Post("/free-keys/{provider}/task-test", { summary: "Run a task test", description: "Opens one issue in the public test repository (barnuri/agent-sandbox-scratch) with the model of this provider pinned, and records whether a pull request opened. One test runs at a time. The PR is never merged. Returns at once with status `running`: poll GET /free-keys for `taskTest`." })
  @Param(PROVIDER_PARAMS)
  @ResponseSchema(TaskTestSchema, { status: 202, description: "The test started." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown provider or a provider without a test model." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "Another task test is running." })
  async taskTest(c: ApiContext): Promise<Response> {
    const { provider } = valid<{ provider: string }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(400, { error: "unknown provider" });
    try {
      return jsonResponse(202, this.service.startTaskTest(provider));
    } catch (error: unknown) {
      if (error instanceof TaskTestBusyError) return jsonResponse(409, { error: error.message });
      return clientError(error);
    }
  }

  @Put("/free-keys/{provider}", { summary: "Add a free model key", description: "Adds one key to the provider list (up to 5, rotated by llm-hub): writes `<provider>-api-key`, `-2` and so on (mode 600) into the secrets directory, updates the Secret llm-hub-provider-keys, starts a restart of only the in-cluster llm-hub and returns the states read right after. Poll GET until the new pod answers. The key is never echoed." })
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
      return clientError(error);
    }
  }

  @Delete("/free-keys/{provider}/{last4}", { summary: "Remove a free model key", description: "Deletes the saved key that ends with `last4`, updates the Secret and restarts only the in-cluster llm-hub." })
  @Param(KEY_PARAMS)
  @ResponseSchema(FreeKeySavedSchema, { description: "Each step's result." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown provider or no saved key with these last 4 characters." })
  async remove(c: ApiContext): Promise<Response> {
    const { provider, last4 } = valid<{ provider: string; last4: string }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(400, { error: "unknown provider" });
    try {
      return jsonResponse(200, await this.service.remove(provider, last4));
    } catch (error: unknown) {
      return clientError(error);
    }
  }

  @Patch("/free-keys/{provider}/{last4}", { summary: "Turn a free model key on or off", description: "A disabled key stays on this host and leaves the Secret, so llm-hub stops using it." })
  @Param(KEY_PARAMS)
  @Body(ENABLED_BODY)
  @ResponseSchema(FreeKeySavedSchema, { description: "Each step's result." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown provider or no saved key with these last 4 characters." })
  async toggle(c: ApiContext): Promise<Response> {
    const { provider, last4 } = valid<{ provider: string; last4: string }>(c, "param");
    if (!isFreeKeyProviderId(provider)) return jsonResponse(400, { error: "unknown provider" });
    try {
      return jsonResponse(200, await this.service.setEnabled(provider, last4, valid<{ enabled: boolean }>(c, "json").enabled));
    } catch (error: unknown) {
      return clientError(error);
    }
  }
}

function clientError(error: unknown): Response {
  if (error instanceof Error && CLIENT_ERRORS.some((type) => error instanceof type)) return jsonResponse(400, { error: error.message });
  throw error;
}
