import { z } from "zod";

const Spread = z.object({ median: z.number().nullable(), p90: z.number().nullable() });
export const OrchStatsRowSchema = z.object({
  key: z.string(), tasks: z.number(), attempts: z.number(), succeeded: z.number(), prOpened: z.number(), merged: z.number(),
  successRate: z.number().nullable(), failures: z.record(z.string(), z.number()),
  attemptMs: Spread, successMs: Spread, timeToPrMs: Spread,
  tokensIn: z.number(), tokensOut: z.number(), costUsd: z.number(), lastUsed: z.string().nullable(),
});
export type OrchStatsRow = z.infer<typeof OrchStatsRowSchema>;

/** `GET /api/stats?since=`: finished nodes of normal orch runs, per model, harness/profile and node kind. */
export const OrchStatsSchema = z.object({
  since: z.string().nullable(), generatedAt: z.string(),
  totals: z.object({ nodes: z.number(), succeeded: z.number(), failed: z.number() }),
  models: z.array(OrchStatsRowSchema), harnesses: z.array(OrchStatsRowSchema), kinds: z.array(OrchStatsRowSchema),
});
export type OrchStats = z.infer<typeof OrchStatsSchema>;
export const OrchStatsQuerySchema = z.object({ since: z.string().optional() });
