import { Body, Controller, Get, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import { RouteCancelSchema, RoutePreviewSchema, RouteSanityRowsSchema, RouteSelectionSchema, type RouteSelection } from "../../../shared/dto/sandbox-route-sanity";
import { jsonResponse } from "../../http/responses";
import { RouteSanityBusyError, RouteSanityInputError } from "../../sandbox/route-sanity/route-sanity-service";
import type { RouteSanityPort } from "../../sandbox/route-sanity/route-sanity-port";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

/** Route sanity of this host. Owner only (`sandboxGuard` owner mode). Nothing runs without an explicit selection. */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxRouteSanityController {
  constructor(private readonly service: RouteSanityPort) {}

  @Get("/route-sanity", { summary: "Route sanity rows", description: "Every route combo with its last verified success and latest attempt, and whether a batch runs." })
  @ResponseSchema(RouteSanityRowsSchema, { description: "Rows and running flag." })
  async rows(): Promise<Response> {
    // Read the flag first: a batch records its results before it stops, so "not running" then means the rows are final.
    const running = await this.service.isRunning();
    return jsonResponse(200, { rows: await this.service.list(), running });
  }

  @Post("/route-sanity/preview", { summary: "Preview a selection", description: "Validates the selection and returns the call count. Makes no call." })
  @Body(RouteSelectionSchema)
  @ResponseSchema(RoutePreviewSchema, { description: "The preview." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Empty, unknown, paid or unavailable selection." })
  preview(c: ApiContext): Promise<Response> {
    return this.guarded(c, (ids) => this.service.preview(ids), 200);
  }

  @Post("/route-sanity/run", { summary: "Run the selected routes", description: "Starts one batch and returns at once." })
  @Body(RouteSelectionSchema)
  @ResponseSchema(RoutePreviewSchema, { description: "The batch started." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Invalid selection." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "A batch already runs." })
  run(c: ApiContext): Promise<Response> {
    return this.guarded(c, (ids) => this.service.start(ids), 200);
  }

  @Post("/route-sanity/cancel", { summary: "Cancel the running batch", description: "Stops the running batch, if any." })
  @ResponseSchema(RouteCancelSchema, { description: "Whether a batch was cancelled." })
  async cancel(): Promise<Response> {
    return jsonResponse(200, { cancelled: await this.service.cancel() });
  }

  private async guarded(c: ApiContext, act: (ids: string[]) => Promise<unknown>, status: number): Promise<Response> {
    try {
      return jsonResponse(status, await act(valid<RouteSelection>(c, "json").ids));
    } catch (error: unknown) {
      if (error instanceof RouteSanityInputError) return jsonResponse(400, { error: error.message });
      if (error instanceof RouteSanityBusyError) return jsonResponse(409, { error: error.message });
      throw error;
    }
  }
}
