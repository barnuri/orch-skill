import { Body, Controller, Get, Param, Post, Query, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto, OkDto } from "../../../shared/dto/common";
import { LessonInputDto, LessonParamsDto, OutcomeInputDto } from "../../../shared/dto/learning";
import { LearningArchiveEntryDto } from "../../../shared/dto/learning-archive";
import { appendLearningArchive, improvementStatus, listLearningArchive } from "../../learning/archive";
import { jsonResponse } from "../../http/responses";
import {
  changeLesson,
  createLesson,
  listRepoLessons,
  recordOutcome,
  revertOutcome,
} from "../../routes/learning-routes";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

@Controller({ path: "/api/learning", tags: ["learning"] })
export class LearningController {
  constructor(private readonly ctx: ServerContext) {}

  @Post("/outcomes", {
    summary: "Record an external task outcome",
    description: "Appends a measured outcome and its source evidence to memory.json through dispatch.ts.",
  })
  @Body(OutcomeInputDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Outcome recorded." })
  outcome(c: ApiContext): Promise<Response> {
    return recordOutcome(this.ctx, valid(c, "json"));
  }

  @Post("/outcomes/{id}/revert", {
    summary: "Revert a learned routing outcome",
    description: "Marks the measured outcome inactive while preserving its evidence and revert metadata.",
  })
  @Param(LessonParamsDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Outcome reverted." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such outcome." })
  revertOutcome(c: ApiContext): Promise<Response> {
    return revertOutcome(this.ctx, valid<{ id: string }>(c, "param").id);
  }

  @Get("/lessons", {
    summary: "List lessons",
    description: "Lists evidence-backed lessons, optionally filtered by repository.",
  })
  @Query(z.object({ repo: z.string().max(512).optional() }))
  @ResponseSchema(z.array(z.object({ id: z.string(), repo: z.string(), text: z.string() }).passthrough()), {
    description: "Stored lessons.",
  })
  lessons(c: ApiContext): Promise<Response> {
    return listRepoLessons(this.ctx, valid<{ repo?: string }>(c, "query").repo ?? "");
  }

  @Get("/archive", {
    summary: "List improvement branch archive",
    description: "Lists branches retained when a weekly improvement did not produce a pull request.",
  })
  @ResponseSchema(z.array(LearningArchiveEntryDto.schema), { description: "Archived improvement branches." })
  async archive(): Promise<Response> {
    return jsonResponse(200, await listLearningArchive(this.ctx));
  }

  @Get("/improvement-status", {
    summary: "Improvement worker status",
    description: "Reports whether the archive file exists, its entry count and the newest entry, to spot archive loss.",
  })
  @ResponseSchema(z.object({
    archiveExists: z.boolean(), entries: z.number(), lastEntryAt: z.string().nullable(),
    lastBranch: z.string().nullable(), fileModifiedAt: z.string().nullable(),
  }), { description: "Improvement worker status." })
  async improvementStatus(): Promise<Response> {
    return jsonResponse(200, await improvementStatus(this.ctx));
  }

  @Post("/archive", {
    summary: "Store an improvement branch archive entry",
    description: "Atomically prepends a branch outcome so the Learning page can show it.",
  })
  @Body(LearningArchiveEntryDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Archive entry stored." })
  async addArchive(c: ApiContext): Promise<Response> {
    await appendLearningArchive(this.ctx, valid(c, "json"));
    return jsonResponse(200, { ok: true });
  }

  @Post("/lessons", {
    summary: "Create a repository lesson",
    description: "Stores a repository lesson and its evidence. New lessons apply by default.",
  })
  @Body(LessonInputDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Lesson stored." })
  create(c: ApiContext): Promise<Response> {
    return createLesson(this.ctx, valid(c, "json"));
  }

  @Post("/lessons/{id}/apply", {
    summary: "Apply a repository lesson",
    description: "Marks a stored lesson active so future prompts include it.",
  })
  @Param(LessonParamsDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Lesson applied." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such lesson." })
  apply(c: ApiContext): Promise<Response> {
    return changeLesson(this.ctx, valid<{ id: string }>(c, "param").id, "apply");
  }

  @Post("/lessons/{id}/revert", {
    summary: "Revert a repository lesson",
    description: "Marks a stored lesson inactive while preserving its evidence.",
  })
  @Param(LessonParamsDto.schema)
  @ResponseSchema(OkDto.schema, { description: "Lesson reverted." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such lesson." })
  revert(c: ApiContext): Promise<Response> {
    return changeLesson(this.ctx, valid<{ id: string }>(c, "param").id, "revert");
  }
}
