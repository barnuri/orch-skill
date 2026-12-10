import { z } from "zod";
import type { SkillSuggestion } from "../../shared/slash-commands";
import { apiBase } from "./hosts";
import { api } from "./client";
import type { ApiResult } from "./result";

const skillsSchema = z.object({ skills: z.array(z.object({ name: z.string(), description: z.string() })) });

export const skillsApi = {
  list: (): Promise<ApiResult<{ skills: SkillSuggestion[] }>> => api.request("GET", `${apiBase()}/skills`, skillsSchema, { quiet: true }),
};
