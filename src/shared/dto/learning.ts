import { z } from "zod";
import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";

@ZodObject({ description: "Evidence that produced an outcome or lesson." })
export class LearningEvidenceDto extends ZodDto {
  @ZodField(z.string().min(1).max(64))
  type!: string;

  @ZodField(z.string().min(1).max(256))
  id!: string;

  @ZodField(z.string().min(1).max(2000))
  detail!: string;
}

@ZodObject({ description: "An external task outcome used for profile learning." })
export class OutcomeInputDto extends ZodDto {
  @ZodField(z.string().min(1).max(128))
  profile!: string;

  @ZodField(z.enum(["success", "failure", "partial"]))
  outcome!: "success" | "failure" | "partial";

  @ZodField(z.string().max(128).optional())
  task_kind?: string;

  @ZodField(z.string().max(2000).optional())
  note?: string;

  @ZodField(z.string().max(128).optional())
  model_id?: string;

  @ZodField(z.string().min(1).max(128).default("external"))
  source!: string;

  @ZodField(z.record(z.string(), z.unknown()).optional())
  evidence?: Record<string, unknown>;
}

@ZodObject({ description: "A repository lesson with its evidence." })
export class LessonInputDto extends ZodDto {
  @ZodField(z.string().min(1).max(512))
  repo!: string;

  @ZodField(z.string().min(1).max(4000))
  text!: string;

  @ZodField(z.array(LearningEvidenceDto.schema).min(1))
  evidence!: Array<{ type: string; id: string; detail: string }>;

  @ZodField(z.boolean().default(true))
  apply!: boolean;
}

@ZodObject({ description: "A lesson id." })
export class LessonParamsDto extends ZodDto {
  @ZodField(z.string().min(1).max(256))
  id!: string;
}
