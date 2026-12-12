import { Body, Controller, Get, Post, Query, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import { InstallApplyInputSchema, InstallStatusSchema } from "../../../shared/dto/sandbox-install";
import { jsonResponse } from "../../http/responses";
import { InstallerBusyError, InstallerPlanError, type InstallerRunner } from "../../sandbox/installer/installer-runner";
import type { ServerContext } from "../../types/server-context";
import { sharedInstaller } from "../../sandbox/installer/installer-registry";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const HEARTBEAT_MS = 10_000;
const EVENTS_QUERY = z.object({ from: z.coerce.number().int().min(0).optional() });

/**
 * Lets the owner install agent-sandbox on this host: check (plan only), apply (real install, one
 * at a time) and a live output stream. Only the owner reaches it (`installerGuard`). The installer
 * path and the GitHub token come from server config and never from the request.
 */
@Controller({ path: "/api/sandbox/installer", tags: ["sandbox"] })
export class SandboxInstallerController {
  constructor(private readonly ctx: ServerContext) {}

  private get runner(): InstallerRunner {
    return this.ctx.sandboxInstaller ?? sharedInstaller(this.ctx.paths.home);
  }

  @Get("/status", { summary: "Read the install state", description: "State, plan table and the last output lines of the installer." })
  @ResponseSchema(InstallStatusSchema, { description: "Install state." })
  status(): Response {
    return jsonResponse(200, this.runner.status());
  }

  @Post("/check", { summary: "Check this host", description: "Runs the installer in plan-only mode. Installs nothing." })
  @ResponseSchema(InstallStatusSchema, { description: "The plan." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "Another install runs." })
  async check(): Promise<Response> {
    try {
      return jsonResponse(200, await this.runner.check());
    } catch (error: unknown) {
      return this.failure(error);
    }
  }

  @Post("/apply", { summary: "Apply the plan", description: "Starts the real install for the plan the owner saw. Needs the plan id of the last check." })
  @Body(InstallApplyInputSchema)
  @ResponseSchema(InstallStatusSchema, { status: 202, description: "Install started." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "Another install runs, or the plan is stale." })
  apply(c: ApiContext): Response {
    try {
      return jsonResponse(202, this.runner.apply(valid<{ planId: string }>(c, "json").planId));
    } catch (error: unknown) {
      return this.failure(error);
    }
  }

  @Get("/events", { summary: "Follow the install output", description: "Server-Sent Events: one `line` event per output line, `state` on every change. Ends when the install ends." })
  @Query(EVENTS_QUERY)
  @ResponseSchema(z.string(), { description: "An event stream." })
  events(c: ApiContext): Response {
    const runner = this.runner;
    const send = new TextEncoder();
    let cursor = valid<{ from?: number }>(c, "query").from ?? 0;
    let stop = (): void => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const emit = (text: string): void => controller.enqueue(send.encode(text));
        const flush = (): void => {
          const next = runner.linesFrom(cursor);
          cursor = next.next;
          for (const line of next.lines) emit(`event: line\ndata: ${JSON.stringify({ line })}\n\n`);
          const status = runner.status();
          emit(`event: state\ndata: ${JSON.stringify({ state: status.state, message: status.message, exitCode: status.exitCode })}\n\n`);
          if (!runner.running) {
            stop();
            controller.close();
          }
        };
        const unsubscribe = runner.subscribe(flush);
        const beat = setInterval(() => emit(": ping\n\n"), HEARTBEAT_MS);
        stop = (): void => {
          unsubscribe();
          clearInterval(beat);
        };
        flush();
      },
      cancel() {
        stop();
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }

  private failure(error: unknown): Response {
    if (error instanceof InstallerBusyError || error instanceof InstallerPlanError) return jsonResponse(409, { error: error.message });
    throw error;
  }
}
