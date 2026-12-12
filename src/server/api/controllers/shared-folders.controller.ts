import { Body, Controller, Delete, Get, Param, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import {
  SharedFolderInputSchema,
  SharedFolderListSchema,
  SharedFolderNameParamsSchema,
  SharedFolderValidationSchema,
} from "../../../shared/dto/shared-folders";
import { jsonResponse } from "../../http/responses";
import { SharedFoldersService } from "../../sandbox/shared-folders";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const REJECTED = "The folder was rejected. The body lists every reason.";
const CLI_FAILED = "The agent-sandbox CLI failed or is not installed on this host.";

/** Read-only host folders that sandbox workers reuse. The CLI of the agent-sandbox checkout owns the rules. */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SharedFoldersController {
  constructor(private readonly service: SharedFoldersService = new SharedFoldersService()) {}

  @Get("/shared-folders", { summary: "List shared folders", description: "Lists the shared folders with the latest validation result of each." })
  @ResponseSchema(SharedFolderListSchema, { description: "Shared folders." })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: CLI_FAILED })
  async list(): Promise<Response> {
    const reply = await this.service.list();
    return jsonResponse(reply.status, reply.body);
  }

  @Post("/shared-folders/validate", { summary: "Validate a shared folder", description: "Checks a folder without saving it. Rejections list every reason." })
  @Body(SharedFolderInputSchema)
  @ResponseSchema(SharedFolderValidationSchema, { description: "Valid." })
  @ResponseSchema(SharedFolderValidationSchema, { status: 422, description: REJECTED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: CLI_FAILED })
  async validate(c: ApiContext): Promise<Response> {
    const reply = await this.service.validate(valid(c, "json"));
    return jsonResponse(reply.status, reply.body);
  }

  @Post("/shared-folders", { summary: "Add a shared folder", description: "Validates the folder and saves it to the host's local shared-folders file." })
  @Body(SharedFolderInputSchema)
  @ResponseSchema(SharedFolderValidationSchema, { status: 201, description: "Saved." })
  @ResponseSchema(SharedFolderValidationSchema, { status: 422, description: REJECTED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: CLI_FAILED })
  async add(c: ApiContext): Promise<Response> {
    const reply = await this.service.add(valid(c, "json"));
    return jsonResponse(reply.status === 200 ? 201 : reply.status, reply.body);
  }

  @Delete("/shared-folders/{name}", { summary: "Remove a shared folder", description: "Removes the entry. The host folder is never touched." })
  @Param(SharedFolderNameParamsSchema)
  @ResponseSchema(SharedFolderValidationSchema.partial(), { description: "Removed." })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: CLI_FAILED })
  async remove(c: ApiContext): Promise<Response> {
    const reply = await this.service.remove(c.req.param("name") as string);
    return jsonResponse(reply.status, reply.body);
  }
}
