import { z } from "zod";

export const STACK_IMAGE_IDS = ["orch", "llm-hub", "dispatcher", "worker"] as const;
export const UPDATE_STATES = ["idle", "checking", "running", "blocked", "done", "failed"] as const;
export const UPDATE_STAGES = ["plan", "guard", "source", "build", "load", "upgrade", "rollout", "rollback", "script"] as const;
export const IMAGE_STATES = ["current", "behind", "unknown"] as const;

export const StackCommitSchema = z.object({ sha: z.string(), subject: z.string(), author: z.string(), date: z.string(), url: z.string() });

export const StackImageRowSchema = z.object({
  id: z.enum(STACK_IMAGE_IDS),
  label: z.string(),
  repo: z.string(),
  runningRef: z.string(),
  runningSha: z.string().nullable(),
  masterSha: z.string().nullable(),
  state: z.enum(IMAGE_STATES),
  missing: z.array(StackCommitSchema),
  missingTotal: z.number().int(),
  note: z.string().nullable(),
});

export const RunningTaskSchema = z.object({ name: z.string(), kind: z.string(), startedAt: z.string().nullable() });

export const DriftSchema = z.object({ kind: z.enum(["chart", "values", "image", "health"]), actual: z.string(), desired: z.string(), action: z.string() });

export const StackPlanSchema = z.object({
  checkedAt: z.string(),
  rows: z.array(StackImageRowSchema),
  toBuild: z.array(z.enum(STACK_IMAGE_IDS)),
  runningTasks: z.array(RunningTaskSchema),
  chart: z.object({ runningRevision: z.string(), desiredRevision: z.string(), desiredDigest: z.string().nullable() }).optional(),
  values: z.object({ runningDigest: z.string(), desiredDigest: z.string() }).optional(),
  drift: z.array(DriftSchema).optional(),
  imagesVerified: z.boolean().optional(),
  healthy: z.boolean().optional(),
});

export const AppliedImageSchema = z.object({ id: z.enum(STACK_IMAGE_IDS), tag: z.string() });

/** One finished update, shown in the same deploy history list as the deploys. */
export const UpdateHistoryItemSchema = z.object({
  at: z.string(),
  ok: z.boolean(),
  message: z.string(),
  stage: z.enum(UPDATE_STAGES).nullable(),
  fix: z.string().nullable(),
  rolledBack: z.boolean(),
  applied: z.array(AppliedImageSchema),
});


/** Reconciler report of sandbox PR 351 (`reconciler-report.json`, schemaVersion 1). Unknown fields are ignored. */
export const RECONCILER_RESULTS = ["disabled", "dry-run", "locked", "busy", "in-sync", "applied", "failed", "rolled-back", "rollback-skipped"] as const;
/** The reconciler ticks every 5 minutes; a report older than three ticks is stale. */
export const RECONCILER_FRESH_MS = 15 * 60_000;
export const ReconcilerReportFileSchema = z.object({
  schemaVersion: z.literal(1),
  at: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "at is not a date"),
  enabled: z.boolean(),
  result: z.enum(RECONCILER_RESULTS),
  desiredSha: z.string().optional(),
  desired: z.record(z.string(), z.string()),
  deployed: z.record(z.string(), z.string()),
  drift: z.array(z.string()),
  lastFailure: z.object({ at: z.string(), reason: z.string() }).optional(),
});
export const ReconcilerDriftSchema = z.object({ name: z.string(), actual: z.string().nullable(), desired: z.string() });
export const ReconcilerStatusSchema = z.object({
  state: z.enum(["absent", "fresh", "stale", "dry-run", "error", "drift"]),
  error: z.string().nullable(),
  ageMs: z.number().nullable(),
  report: ReconcilerReportFileSchema.nullable(),
  drift: z.array(ReconcilerDriftSchema).default([]),
});
export type ReconcilerReport = z.infer<typeof ReconcilerReportFileSchema>;
export type ReconcilerDrift = z.infer<typeof ReconcilerDriftSchema>;
export type ReconcilerStatus = z.infer<typeof ReconcilerStatusSchema>;


export const UpdateStatusSchema = z.object({
  /** Always true on a server that has this feature. A remote that answers 404 is older. */
  supported: z.literal(true),
  state: z.enum(UPDATE_STATES),
  message: z.string(),
  stage: z.enum(UPDATE_STAGES).nullable(),
  fix: z.string().nullable(),
  rolledBack: z.boolean(),
  plan: StackPlanSchema.nullable(),
  /** Why the plan could not be read (no cluster, no checkout), with the fix; null when it was read. */
  planError: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  lineCount: z.number().int(),
  lines: z.array(z.string()),
  history: z.array(UpdateHistoryItemSchema),
  /** The sandbox reconciler report (PR 351) read from the shared home; absent on an older server. */
  reconciler: ReconcilerStatusSchema.optional(),
});

export const UpdateInputSchema = z.object({ confirmRunningTasks: z.boolean().default(false), images: z.array(z.enum(STACK_IMAGE_IDS)).max(4).optional() }).strict();

export type StackImageId = (typeof STACK_IMAGE_IDS)[number];
export type StackCommit = z.infer<typeof StackCommitSchema>;
export type StackImageRow = z.infer<typeof StackImageRowSchema>;
export type RunningTask = z.infer<typeof RunningTaskSchema>;
export type StackPlan = z.infer<typeof StackPlanSchema>;
export type UpdateHistoryItem = z.infer<typeof UpdateHistoryItemSchema>;
export type UpdateStatus = z.infer<typeof UpdateStatusSchema>;
export type UpdateState = (typeof UPDATE_STATES)[number];
export type UpdateInput = z.infer<typeof UpdateInputSchema>;

export const AutoUpdateSettingsSchema = z.object({ enabled: z.boolean(), intervalMinutes: z.number().int().min(5).max(1440), approval: z.literal("owner-enabled").optional() }).strict();
export const AutoAuditSchema = z.object({ at: z.string(), action: z.enum(["skipped", "started", "done", "failed"]), reason: z.string(), behind: z.number().int() });
/** The scheduled update of this host: settings, how far behind it is, the last auto update, the next check and the audit tail. */
export const AutoUpdateStatusSchema = AutoUpdateSettingsSchema.extend({ behind: z.number().int(), lastAutoUpdateAt: z.string().nullable(), nextCheckAt: z.string().nullable(), audit: z.array(AutoAuditSchema) });
export type AutoUpdateSettings = z.infer<typeof AutoUpdateSettingsSchema>;
export type AutoUpdateStatus = z.infer<typeof AutoUpdateStatusSchema>;
