import { z } from "zod";
import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";

@ZodObject({ description: "A branch retained by the weekly improvement loop." })
export class LearningArchiveEntryDto extends ZodDto {
  @ZodField(z.string().min(1).max(512))
  branch!: string;

  @ZodField(z.string().min(1).max(128))
  slug!: string;

  @ZodField(z.string().min(1).max(2000))
  reason!: string;

  @ZodField(z.number().min(0).max(1).nullable())
  baselineScore!: number | null;

  @ZodField(z.number().min(0).max(1).nullable())
  candidateScore!: number | null;

  @ZodField(z.iso.datetime())
  createdAt!: string;

  @ZodField(z.url().nullable())
  pullRequestUrl!: string | null;
}
