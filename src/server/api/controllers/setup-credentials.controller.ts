import { Body, Controller, Get, Param, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";
import { ErrorDto } from "../../../shared/dto/common";
import { jsonResponse } from "../../http/responses";
import { CredentialRunSchema, NoCheckoutError, NotWaitingError, RECIPE_LOGIN, RunBusyError, UnknownProviderError, type CredentialAgentService } from "../../setup/credential-agent";
import { readSetupStates } from "../../setup/setup-status";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const StartSchema = z.object({ url: z.string().url().max(300).optional(), code: z.string().max(20).optional() });
const AnswerSchema = z.object({ value: z.string().max(200) });
const AutoSchema = z.object({ enabled: z.boolean().optional(), run: z.boolean().optional() });
const RunsSchema = z.object({ runs: z.array(CredentialRunSchema), accounts: z.array(z.string()), auto: z.boolean() });

function fail(err: unknown): Response {
  const status = err instanceof UnknownProviderError ? 404 : err instanceof RunBusyError ? 409 : err instanceof NotWaitingError ? 409 : err instanceof NoCheckoutError ? 503 : 400;
  return jsonResponse(status, { error: err instanceof Error ? err.message : "error" });
}

/**
 * The Playwright credential agent behind the Setup cards: "Get key", the needs-you answer box, and auto mode.
 * Owner only. A run never returns a key, a password or a token.
 */
@Controller({ path: "/api/sandbox/setup-items", tags: ["sandbox"] })
export class SetupCredentialsController {
  constructor(private readonly agent: CredentialAgentService, private readonly home: string) {}

  @Get("/runs", { summary: "Credential agent runs", description: "The newest run per card, the stored login account ids and the auto mode flag. No value is returned." })
  @ResponseSchema(RunsSchema, { description: "Runs." })
  async runs(): Promise<Response> {
    if (this.agent.autoEnabled()) {
      // Auto mode: a missing key card whose login account is stored gets a run. Throttled to one pass per 30 minutes.
      void readSetupStates(this.home).then((states) => this.agent.auto(states.filter((s) => s.status === "missing").map((s) => s.id), RECIPE_LOGIN)).catch(() => undefined);
    }
    return jsonResponse(200, { runs: this.agent.latest(), accounts: await this.agent.accounts(), auto: this.agent.autoEnabled() });
  }

  @Post("/{id}/get-key", { summary: "Get a key with the credential agent", description: "Starts a visible browser on this host that signs in with the stored account and creates the key or finishes the login. Pauses with `needs-you` for OTP, MFA, device approval or CAPTCHA." })
  @Param(z.object({ id: z.string() }))
  @Body(StartSchema)
  @ResponseSchema(CredentialRunSchema, { status: 202, description: "Started." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "A run for this card is already active." })
  start(c: ApiContext): Response {
    try {
      const body = valid<z.infer<typeof StartSchema>>(c, "json");
      return jsonResponse(202, this.agent.start(c.req.param("id") as string, { ...(body.url ? { url: body.url } : {}), ...(body.code ? { code: body.code } : {}) }));
    } catch (err) {
      return fail(err);
    }
  }

  @Get("/runs/{run}", { summary: "One credential agent run", description: "Status, step and the needs-you prompt. No value." })
  @Param(z.object({ run: z.string() }))
  @ResponseSchema(CredentialRunSchema, { description: "The run." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such run." })
  get(c: ApiContext): Response {
    const run = this.agent.get(c.req.param("run") as string);
    return run === null ? jsonResponse(404, { error: "not found" }) : jsonResponse(200, run);
  }

  @Post("/runs/{run}/answer", { summary: "Answer a paused run", description: "Sends the OTP or device code, or an empty value when the owner finished the step by hand in the browser. The value is read once and deleted." })
  @Param(z.object({ run: z.string() }))
  @Body(AnswerSchema)
  @ResponseSchema(z.object({ ok: z.boolean() }), { description: "Sent." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The run is not waiting." })
  answer(c: ApiContext): Response {
    try {
      this.agent.answer(c.req.param("run") as string, valid<{ value: string }>(c, "json").value.trim());
      return jsonResponse(200, { ok: true });
    } catch (err) {
      return fail(err);
    }
  }

  @Post("/auto", { summary: "Credential agent auto mode", description: "`enabled` turns auto mode on or off. `run: true` starts a run now for every missing key card whose login account is stored." })
  @Body(AutoSchema)
  @ResponseSchema(z.object({ auto: z.boolean(), started: z.array(CredentialRunSchema) }), { description: "Auto mode state and runs started." })
  async auto(c: ApiContext): Promise<Response> {
    const body = valid<z.infer<typeof AutoSchema>>(c, "json");
    if (body.enabled !== undefined) this.agent.setAuto(body.enabled);
    const started = body.run === true ? await this.agent.auto((await readSetupStates(this.home)).filter((s) => s.status === "missing").map((s) => s.id), RECIPE_LOGIN, true) : [];
    return jsonResponse(200, { auto: this.agent.autoEnabled(), started });
  }
}
