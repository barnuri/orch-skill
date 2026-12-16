import { z } from "zod";

/** The ranking sources the card lists. Each id is a catalog entry of a `ranking-source-*` kind. */
export const RANKING_SOURCE_IDS = ["artificial-analysis", "lmarena", "bridgebench", "swe-bench", "aider-polyglot", "hf-open-llm"] as const;
export type RankingSourceId = (typeof RANKING_SOURCE_IDS)[number];

export const RANKING_STATUSES = ["ok", "needs_key", "needs_export", "invalid_key", "failed", "not_fetched"] as const;

/** One source row. It never carries a key or the export text. */
export const RankingRowSchema = z.object({
  id: z.enum(RANKING_SOURCE_IDS),
  name: z.string(),
  kind: z.enum(["ranking-source-key", "ranking-source-file", "ranking-source-public"]),
  status: z.enum(RANKING_STATUSES),
  /** One sentence for a status that is not ok, or an empty string. Never holds a key. */
  reason: z.string(),
  /** ISO time of the last fetch that wrote the benchmark file, or null when none ran. */
  lastFetch: z.string().nullable(),
  /** Models of the benchmark file that carry a score from this source, or null when no file exists. */
  modelsMatched: z.number().int().nonnegative().nullable(),
  /** Licence or attribution line shown under the row. */
  licence: z.string(),
  /** A key (keyed source) or an export (file source) is saved on this host. */
  stored: z.boolean(),
});

export const RANKING_REFRESH_STATES = ["idle", "running", "done", "failed"] as const;

export const RankingRefreshSchema = z.object({
  state: z.enum(RANKING_REFRESH_STATES),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** One sentence: what was fetched and what the hub did with it. */
  summary: z.string(),
  /** The exact command to run when the hub image cannot take the new data, or an empty string. */
  command: z.string(),
});

/** What the in-cluster llm-hub reports about its benchmark data. */
export const RankingHubSchema = z.object({
  /** `embedded`: built into the image. `override`: the file pushed from this host. `old_image`: the hub has no benchmark endpoint yet. `down`: no answer. */
  state: z.enum(["embedded", "override", "old_image", "down"]),
  generated: z.string().nullable(),
  models: z.number().int().nonnegative().nullable(),
});

export const RankingSchema = z.object({
  rows: z.array(RankingRowSchema),
  /** The `generated` date of the benchmark file on this host, or null. */
  generated: z.string().nullable(),
  models: z.number().int().nonnegative().nullable(),
  hub: RankingHubSchema,
  refresh: RankingRefreshSchema,
});

export const RankingKeyInputSchema = z.object({
  key: z.string().trim().min(8).max(512).regex(/^[\x21-\x7e]+$/, "must be one token without spaces"),
});

export const RANKING_EXPORT_MAX_CHARS = 1_000_000;

export const RankingExportInputSchema = z.object({
  text: z.string().trim().min(1).max(RANKING_EXPORT_MAX_CHARS),
});

export const RANKING_TEST_STATES = ["ok", "invalid_key", "rate_limited", "needs_key", "needs_export", "bad_export", "unreachable"] as const;

export const RankingTestSchema = z.object({
  id: z.enum(RANKING_SOURCE_IDS),
  ok: z.boolean(),
  state: z.enum(RANKING_TEST_STATES),
  /** One safe sentence. It never holds a key. */
  detail: z.string(),
  /** Rows the source returned or the export holds, or null. */
  rows: z.number().int().nonnegative().nullable(),
  checkedAt: z.string(),
});

export const RankingSavedSchema = z.object({
  saved: z.boolean(),
  /** The export rows read, or null for a key. */
  rows: z.number().int().nonnegative().nullable(),
  ranking: RankingSchema,
});

export type RankingRow = z.infer<typeof RankingRowSchema>;
export type Ranking = z.infer<typeof RankingSchema>;
export type RankingRefresh = z.infer<typeof RankingRefreshSchema>;
export type RankingHub = z.infer<typeof RankingHubSchema>;
export type RankingKeyInput = z.infer<typeof RankingKeyInputSchema>;
export type RankingExportInput = z.infer<typeof RankingExportInputSchema>;
export type RankingTest = z.infer<typeof RankingTestSchema>;
export type RankingSaved = z.infer<typeof RankingSavedSchema>;
