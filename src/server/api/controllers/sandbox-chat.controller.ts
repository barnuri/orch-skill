import { Body, Controller, Get, Param, Patch, Post, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import {
  SandboxQuestionAnswerSchema,
  SandboxQuestionParamsSchema,
  SandboxSessionCreateSchema,
  SandboxSessionDetailSchema,
  SandboxSessionIdParamsSchema,
  SandboxSessionListSchema,
  SandboxSessionMessageSchema,
  SandboxSessionPatchSchema,
  SandboxSessionSchema,
  SandboxSessionTaskInputSchema,
  SandboxSessionTaskReplySchema,
} from "../../../shared/dto/sandbox-chat";
import { forwardToDispatcher } from "../../sandbox/proxy";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const NOT_CONFIGURED = "No agent-sandbox status source or token on this server.";
const UNREACHABLE = "The agent-sandbox dispatcher did not answer.";
const STREAM = "A Server-Sent Events stream of row, delta, done and error events.";

/**
 * Chat sessions of the agent-sandbox dispatcher: a transcript with tool calls, diffs, thinking and
 * interactive questions over one or more read-only repositories. The dispatcher token never reaches the browser.
 */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxChatController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/chat/sessions", { summary: "List chat sessions", description: "Newest activity first." })
  @ResponseSchema(SandboxSessionListSchema, { description: "Sessions." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  list(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "");
  }

  @Post("/chat/sessions", { summary: "Start a chat session", description: "Every repository must be on the dispatcher allow-list." })
  @Body(SandboxSessionCreateSchema)
  @ResponseSchema(SandboxSessionSchema, { status: 201, description: "The new session." })
  @ResponseSchema(ErrorDto.schema, { status: 403, description: "A repository is not allow-listed." })
  create(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "", valid(c, "json"));
  }

  @Get("/chat/sessions/{id}", { summary: "Read a chat session", description: "The session and its whole transcript. Use it to reload a session or to poll while it runs." })
  @Param(SandboxSessionIdParamsSchema)
  @ResponseSchema(SandboxSessionDetailSchema, { description: "The session and its rows." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such session." })
  read(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/${this.id(c)}`);
  }

  @Patch("/chat/sessions/{id}", { summary: "Change a chat session", description: "Changes the repository set for the next turn, or the title." })
  @Param(SandboxSessionIdParamsSchema)
  @Body(SandboxSessionPatchSchema)
  @ResponseSchema(SandboxSessionSchema, { description: "The changed session." })
  patch(c: ApiContext): Promise<Response> {
    return this.forward(c, "PATCH", `/${this.id(c)}`, valid(c, "json"));
  }

  @Post("/chat/sessions/{id}/messages", { summary: "Send a chat message", description: "Starts a turn and streams it." })
  @Param(SandboxSessionIdParamsSchema)
  @Body(SandboxSessionMessageSchema)
  @ResponseSchema(z.string(), { description: STREAM })
  message(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/${this.id(c)}/messages`, valid(c, "json"));
  }

  @Post("/chat/sessions/{id}/questions/{qid}", { summary: "Answer an agent question", description: "A null answers list skips the question. The reply streams the continued turn." })
  @Param(SandboxQuestionParamsSchema)
  @Body(SandboxQuestionAnswerSchema)
  @ResponseSchema(z.string(), { description: STREAM })
  answer(c: ApiContext): Promise<Response> {
    const { id, qid } = valid<{ id: string; qid: string }>(c, "param");
    return this.forward(c, "POST", `/${encodeURIComponent(id)}/questions/${encodeURIComponent(qid)}`, valid(c, "json"));
  }

  @Post("/chat/sessions/{id}/task", { summary: "Create a task from a chat session", description: "One repository: the single task shape. Two or more: a task group." })
  @Param(SandboxSessionIdParamsSchema)
  @Body(SandboxSessionTaskInputSchema)
  @ResponseSchema(SandboxSessionTaskReplySchema, { status: 201, description: "The created task or group." })
  task(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/${this.id(c)}/task`, valid(c, "json"));
  }

  private id(c: ApiContext): string {
    return encodeURIComponent(valid<{ id: string }>(c, "param").id);
  }

  private forward(c: ApiContext, method: "GET" | "POST" | "PATCH", suffix: string, body?: unknown): Promise<Response> {
    return forwardToDispatcher({
      home: this.ctx.paths.home,
      method,
      path: `/chat/sessions${suffix}`,
      ...(body === undefined ? {} : { body }),
      signal: c.req.raw.signal,
    });
  }
}
