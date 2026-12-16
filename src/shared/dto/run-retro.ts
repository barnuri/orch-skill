import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

@ZodObject({ description: "A run retro: deterministic timeline, idle, waste, quality, cost and findings, plus retro.md." })
export class RunRetroDto extends ZodDto {
  @ZodField(z.record(z.string(), z.unknown()), { description: "The retro data, the same shape as `<run>/retro.json` (`dispatch.ts run retro <run> --json`)." })
  retro!: Record<string, unknown>;

  @ZodField(z.string(), { description: "retro.md: the data as markdown, with the retro-writer's 'What to change next run' section when it exists." })
  markdown!: string;

  @ZodField(z.string().nullable(), { description: "The retro-writer's 'What to change next run' text, null when none was written." })
  next!: string | null;
}
