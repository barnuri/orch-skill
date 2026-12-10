import { Body, Controller, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { IntakeInputDto, IntakeResultDto } from "../../../shared/dto/intake";
import { ErrorDto } from "../../../shared/dto/common";
import type { IntakeInput, IntakeResult, IntakeTaskMetadata } from "../../../shared/types/intake";
import { chatServiceFor } from "../../chats/service";
import { dispatchFailureStatus, spawnDispatch } from "../../dispatch";
import { jsonResponse } from "../../http/responses";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { failure } from "./projects.controller";
import { valid } from "./support";

function metadataOf(input: IntakeInput): IntakeTaskMetadata {
  return {
    issue: input.issue,
    repo: input.repo,
    trace_id: input.trace_id,
    ...(input.source === undefined ? {} : { source: input.source }),
    ...(input.data_policy === undefined ? {} : { data_policy: input.data_policy }),
  };
}

function descriptionOf(input: IntakeInput): string {
  return JSON.stringify({ task: metadataOf(input), prompt: input.prompt });
}

@Controller({ path: "/api", tags: ["intake"] })
export class IntakeController {
  constructor(private readonly ctx: ServerContext) {}

  @Post("/intake", {
    summary: "Create a chat or run from an external task",
    description: "Creates and starts a chat for the supplied prompt, or creates an empty run with the task prompt and metadata in its description. The authenticated caller must choose the target kind and provide issue, repo and trace_id.",
  })
  @Body(IntakeInputDto.schema)
  @ResponseSchema(IntakeResultDto.schema, { status: 201, description: "Created." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Invalid intake request or dispatch arguments." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The requested run id already exists." })
  async create(c: ApiContext): Promise<Response> {
    const input = valid<IntakeInput>(c, "json");
    const metadata = metadataOf(input);
    try {
      if (input.kind === "chat") {
        const service = chatServiceFor(this.ctx);
        const chat = service.createChat({
          title: input.title,
          project_id: input.project_id,
          harness: input.harness,
          profile: input.profile,
          model_id: input.model_id,
          cwd: input.cwd,
          subfolder: input.subfolder,
          effort: input.effort,
        });
        service.submit(chat.id, { content: JSON.stringify({ task: metadata, prompt: input.prompt }) });
        const result: IntakeResult = { kind: "chat", id: chat.id, url: `/#/chats/${encodeURIComponent(chat.id)}`, metadata };
        return jsonResponse(201, result);
      }

      const args = ["run", "start", input.title];
      if (input.id !== undefined) {
        args.push("--id", input.id);
      }
      args.push("--description", descriptionOf(input));
      const result = await spawnDispatch(this.ctx, args);
      if (result.code !== 0) {
        return jsonResponse(dispatchFailureStatus(result), { error: result.err || result.out || `dispatch exited ${result.code}` });
      }
      const id = result.out.split(/\s+/).at(-1) ?? input.id ?? "";
      if (id.length === 0) {
        return jsonResponse(500, { error: "dispatch did not return a run id" });
      }
      const body: IntakeResult = { kind: "run", id, url: `/#/run/${encodeURIComponent(id)}`, metadata };
      return jsonResponse(201, body);
    } catch (err: unknown) {
      return failure(err);
    }
  }
}
