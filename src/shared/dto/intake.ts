import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

import { INTAKE_DATA_POLICIES, INTAKE_KINDS, type IntakeDataPolicy } from "../types/intake";

const dataPolicy = z.enum(INTAKE_DATA_POLICIES);
const requiredText = (max: number) => z.string().trim().min(1).max(max);

const metadataShape = {
  issue: requiredText(500),
  repo: requiredText(500),
  trace_id: requiredText(200),
  source: z.string().trim().min(1).max(200).optional(),
  data_policy: dataPolicy.optional(),
};

const chatInput = z.object({
  kind: z.literal("chat"),
  title: requiredText(200),
  prompt: requiredText(100000),
  project_id: z.string().max(100).nullable().optional(),
  harness: requiredText(100),
  profile: requiredText(200),
  model_id: z.string().max(200).nullable().optional(),
  cwd: z.string().max(1000).nullable().optional(),
  subfolder: z.string().max(1500).nullable().optional(),
  effort: z.enum(["low", "medium", "high", "max"]).nullable().optional(),
  ...metadataShape,
}).strict();

const runInput = z.object({
  kind: z.literal("run"),
  title: requiredText(200),
  prompt: requiredText(100000),
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/).optional(),
  ...metadataShape,
}).strict();

export const IntakeInputSchema = z.discriminatedUnion("kind", [chatInput, runInput]);

@ZodObject({ description: "Task metadata preserved with an externally created chat or run." })
export class IntakeTaskMetadataDto extends ZodDto {
  @ZodField(requiredText(500), { description: "Issue id or URL that produced the task." })
  issue!: string;

  @ZodField(requiredText(500), { description: "Repository slug or URL that owns the task." })
  repo!: string;

  @ZodField(requiredText(200), { description: "Distributed trace id for the task." })
  trace_id!: string;

  @ZodField(z.string().max(200).optional(), { description: "External system that submitted the task." })
  source?: string;

  @ZodField(dataPolicy.optional(), { description: "Requested provider data policy." })
  data_policy?: IntakeDataPolicy;
}

@ZodObject({ description: "External intake request for a chat or run." })
export class IntakeInputDto extends ZodDto {
  @ZodField(z.union([z.literal("chat"), z.literal("run")]), { description: "Resource to create. Additional fields depend on this value." })
  kind!: "chat" | "run";

  static override schema = z.object({ kind: z.enum(INTAKE_KINDS) }).passthrough().superRefine((value, context) => {
    const result = IntakeInputSchema.safeParse(value);
    if (!result.success) {
      for (const issue of result.error.issues) {
        context.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    }
  });
}

@ZodObject({ description: "The chat or run created by external task intake." })
export class IntakeResultDto extends ZodDto {
  @ZodField(z.enum(INTAKE_KINDS), { description: "Created orch resource kind." })
  kind!: (typeof INTAKE_KINDS)[number];

  @ZodField(z.string().min(1), { description: "Created chat or run id." })
  id!: string;

  @ZodField(z.string().min(1), { description: "Dashboard path for the created resource." })
  url!: string;

  @ZodField(IntakeTaskMetadataDto.schema, { description: "Task metadata accepted with the request." })
  metadata!: IntakeTaskMetadataDto;
}
