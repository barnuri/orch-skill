import { z } from "zod";

export const INSTALL_STATES = ["idle", "checking", "ready", "running", "failed", "done", "resume"] as const;
export const INSTALL_ROW_STATUSES = ["present", "missing", "outdated", "unknown"] as const;

export const InstallStateSchema = z.enum(INSTALL_STATES);

export const InstallPlanRowSchema = z.object({
  name: z.string(),
  status: z.enum(INSTALL_ROW_STATUSES),
  detail: z.string(),
  action: z.string(),
});

export const InstallPlanSchema = z.object({
  id: z.string(),
  rows: z.array(InstallPlanRowSchema),
  nextStep: z.string(),
  upToDate: z.boolean(),
});

export const InstallStatusSchema = z.object({
  state: InstallStateSchema,
  platform: z.string(),
  installerDir: z.string(),
  plan: InstallPlanSchema.nullable(),
  message: z.string(),
  exitCode: z.number().int().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** Number of output lines since the last apply started. `GET /events?from=` resumes from here. */
  lineCount: z.number().int(),
  /** The last output lines, secrets removed. */
  lines: z.array(z.string()),
});

export const InstallApplyInputSchema = z.object({ planId: z.string().min(1).max(100) }).strict();

export type InstallState = z.infer<typeof InstallStateSchema>;
export type InstallPlanRow = z.infer<typeof InstallPlanRowSchema>;
export type InstallPlan = z.infer<typeof InstallPlanSchema>;
export type InstallStatus = z.infer<typeof InstallStatusSchema>;
