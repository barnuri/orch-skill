import { Body, Controller, Get, Param, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto, OkDto } from "../../../shared/dto/common";
import { LoginIdParamsDto, LoginStartDto, LoginStatusDto } from "../../../shared/dto/logins";
import { jsonResponse } from "../../http/responses";
import { COPILOT_LOGIN_DIR, COPILOT_LOGIN_HARNESS, copilotLoginCommand, type CopilotLoginAction } from "../../logins/copilot-login";
import { EXTERNAL_LOGINS, externalLoginCommand } from "../../logins/external-login";
import { LoginRunner } from "../../logins/login-runner";
import { KubectlLoginRuntime } from "../../logins/kubectl-login-runtime";
import { JulesKeyWriter, bunKubectl } from "../../logins/jules-key-writer";
import { JulesKeyDto } from "../../../shared/dto/logins";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";
import { parseCopilotStatus } from "../../../shared/copilot/copilot-status";
import { recordLogin } from "../../setup/setup-status";
import { orchHome } from "../../../../skills/orch/core/state/home.ts";

@Controller({ path: "/api", tags: ["harnesses"] })
export class LoginsController {
  constructor(
    private readonly runner: LoginRunner = new LoginRunner({ runtime: new KubectlLoginRuntime() }),
    private readonly julesKey: Pick<JulesKeyWriter, "save"> = new JulesKeyWriter(bunKubectl),
  ) {}

  @Post("/harnesses/jules/key", {
    summary: "Save the Jules API key",
    description: "Writes the key to `harness-logins/jules` (mode 0600) through a short-lived Secret and Job. The key is never echoed or logged.",
  })
  @Body(JulesKeyDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Saved." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Invalid key or the save Job failed." })
  async saveJulesKey(c: ApiContext): Promise<Response> {
    try {
      await this.julesKey.save(valid<{ key: string }>(c, "json").key);
      safeRecord("jules", true);
      return jsonResponse(200, { ok: true });
    } catch (err) {
      return jsonResponse(400, { error: err instanceof Error ? err.message : "could not save the key" });
    }
  }

  @Post("/harnesses/login", {
    summary: "Start a harness login Job",
    description: "Starts `<harness> login` in a Kubernetes Job. The Job mounts `harness-logins/<harness>` read-write and ends after success or 10 minutes.",
  })
  @Body(LoginStartDto.schema)
  @ResponseSchema(LoginStatusDto.schema, { status: 201, description: "Started." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Invalid harness or login request." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "A login Job is already running for the harness." })
  async start(c: ApiContext): Promise<Response> {
    try {
      const body = valid<{ harness: string; command?: string; config_path?: string; action?: CopilotLoginAction }>(c, "json");
      const external = EXTERNAL_LOGINS[body.harness];
      if (body.action !== undefined && body.harness !== COPILOT_LOGIN_HARNESS && external === undefined) {
        throw new Error("action is only for the copilot, kiro, devin and cursor harnesses");
      }
      const status = await this.runner.start(
        body.action === undefined
          ? {
              harness: body.harness,
              ...(body.command === undefined ? {} : { command: body.command }),
              ...(body.config_path === undefined ? {} : { configPath: body.config_path }),
            }
          : external === undefined
            ? { harness: body.harness, command: copilotLoginCommand(body.action), configPath: COPILOT_LOGIN_DIR }
            : { harness: body.harness, command: externalLoginCommand(body.harness, body.action), configPath: external.dir },
      );
      return jsonResponse(201, status);
    } catch (err) {
      return jsonResponse( err instanceof Error && err.message.includes("already running") ? 409 : 400, {
        error: err instanceof Error ? err.message : "invalid login request",
      });
    }
  }

  @Get("/harnesses/login/{id}", {
    summary: "Read a harness login Job",
    description: "Returns the current state and all output received for one login Job.",
  })
  @Param(LoginIdParamsDto.schema)
  @ResponseSchema(LoginStatusDto.schema, { description: "The login Job state." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such login Job." })
  read(c: ApiContext): Response {
    const status = this.runner.get(c.req.param("id") as string);
    if (status !== null && status.state !== "running") {
      const parsed = parseCopilotStatus(status.output);
      if (parsed !== null) safeRecord(status.harness, parsed.signedIn);
    }
    return status === null ? jsonResponse(404, { error: "not found" }) : jsonResponse(200, status);
  }

  @Get("/harnesses/login/{id}/events", {
    summary: "Stream a harness login Job",
    description: "Streams output and state events for one login Job as Server-Sent Events. Reconnect reads current state first.",
  })
  @Param(LoginIdParamsDto.schema)
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such login Job." })
  events(c: ApiContext): Response {
    return this.runner.stream(c.req.param("id") as string, c.req.raw.signal);
  }

  @Post("/harnesses/login/{id}/stop", {
    summary: "Stop a harness login Job",
    description: "Stops a running login Job and removes it from Kubernetes.",
  })
  @Param(LoginIdParamsDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Stopped." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "The login Job is missing or is not running." })
  async stop(c: ApiContext): Promise<Response> {
    return await this.runner.stop(c.req.param("id") as string)
      ? jsonResponse(200, { ok: true })
      : jsonResponse(404, { error: "not found or not running" });
  }
}

/** Feeds the Setup card status: only "signed in or not", never the output. */
function safeRecord(id: string, ok: boolean): void {
  try {
    recordLogin(orchHome(), id, ok);
  } catch {
    // The status file is a convenience: a failed write leaves the card at its last state.
  }
}
