import { z } from "zod";

import { FREE_KEY_PROVIDER_IDS } from "../free-key-providers";

export const FREE_KEY_STATES = ["no_key", "ready", "cooling", "exhausted", "unhealthy", "no_working_model", "unknown"] as const;

export const VERIFIED_MODEL_STATES = ["works", "balance", "not_entitled", "auth", "timeout", "rate_limited", "overloaded", "error", "unprobed"] as const;

/** One candidate model and the result of the last tiny probe llm-hub sent to it. */
export const VerifiedModelSchema = z.object({
  model: z.string(),
  state: z.enum(VERIFIED_MODEL_STATES),
  /** The hub's routing standing: verified, unprobed, no_tools or unusable. */
  standing: z.string(),
  latencyMs: z.number().nonnegative().nullable(),
  tools: z.boolean().nullable(),
  /** Epoch ms of the last probe, or null when never probed. */
  probedAtMs: z.number().nonnegative().nullable(),
  /** Short cause from the provider, or an empty string. */
  detail: z.string(),
});

export const VERIFICATIONS = ["verified", "unprobed", "no_working_model", "unknown"] as const;

export const KEY_STATES = ["ready", "cooling", "invalid", "disabled", "unknown"] as const;

/** One saved key of a provider. It carries the last 4 characters and never the key. */
export const FreeKeyItemSchema = z.object({
  last4: z.string().min(1).max(4),
  enabled: z.boolean(),
  /** What llm-hub reports for this key. `disabled` for a key the owner turned off, `unknown` when the hub does not list it yet. */
  state: z.enum(KEY_STATES),
  /** Seconds until a cooling key is used again, or null. */
  coolingSeconds: z.number().int().nonnegative().nullable(),
});

/** One provider row. It never carries a key: only whether a key file exists on the host. */
export const TASK_TEST_STATUSES = ["running", "pr_opened", "failed", "closed"] as const;

/** The last task test of a provider: one real task on a pinned model in the public test repository. */
export const TaskTestSchema = z.object({
  /** A free provider id, or a budget source id (`login:kilo`, `native:<model>`). */
  provider: z.string().min(1),
  model: z.string(),
  status: z.enum(TASK_TEST_STATUSES),
  /** When the test started (ISO). */
  at: z.string(),
  seconds: z.number().nonnegative().nullable(),
  prUrl: z.string().nullable(),
  /** Why it failed or closed, or an empty string. */
  message: z.string(),
});

export const FreeKeyRowSchema = z.object({
  provider: z.enum(FREE_KEY_PROVIDER_IDS),
  name: z.string(),
  dataPolicy: z.enum(["no-train", "may-train"]),
  /** The state llm-hub reports, or `unknown` when the hub does not answer. */
  state: z.enum(FREE_KEY_STATES),
  needsKey: z.boolean(),
  needsAccountId: z.boolean(),
  /** A key file for this provider exists in the secrets directory of this host. */
  keySaved: z.boolean(),
  /** Every saved key in rotation order, enabled keys first. */
  keys: z.array(FreeKeyItemSchema),
  models: z.number().int().nonnegative().nullable(),
  /** Seconds until a cooling provider is tried again, or null. */
  coolingSeconds: z.number().int().nonnegative().nullable(),
  /** One sentence the owner needs, or an empty string. */
  note: z.string(),
  /** Why the hub cools this provider (for example a 429), or an empty string. */
  cooldownReason: z.string(),
  /** When the cooldown ends (epoch ms), or null. */
  cooledUntilMs: z.number().nonnegative().nullable(),
  /** `unknown` when the hub is too old to probe models. */
  verification: z.enum(VERIFICATIONS).default("unknown"),
  candidateCount: z.number().int().nonnegative().default(0),
  verifiedCount: z.number().int().nonnegative().default(0),
  /** A probe pass runs now. */
  probing: z.boolean().default(false),
  /** Why no model works, in the hub's words, or an empty string. */
  verificationReason: z.string().default(""),
  models_verified: z.array(VerifiedModelSchema).default([]),
  /** The last task test of this provider, or null. */
  taskTest: TaskTestSchema.nullable().optional(),
});

export const FreeKeysSchema = z.object({
  /** `down` when /api/free/status of the in-cluster llm-hub did not answer: rows then show `unknown`. */
  hub: z.enum(["ready", "down"]),
  rows: z.array(FreeKeyRowSchema),
  /** Provider ids in the order the free groups try them. Saved in the hub; the built-in order when the hub has none. */
  order: z.array(z.enum(FREE_KEY_PROVIDER_IDS)),
});

export const FreeKeyInputSchema = z.object({
  key: z.string().trim().min(8).max(512).regex(/^[\x21-\x7e]+$/, "must be one token without spaces"),
  /** Cloudflare only: letters and digits. */
  accountId: z.string().trim().regex(/^[A-Za-z0-9]{1,64}$/, "letters and digits only").optional(),
});

/** What happened to a saved key, step by step. A step that failed names the cause and never the key. */
export const FreeKeySavedSchema = z.object({
  file: z.literal(true),
  secret: z.boolean(),
  /** The rolling restart of the in-cluster llm-hub was started. The new pod needs about 20 s, so `keys` may still show the old state. */
  restarted: z.boolean(),
  error: z.string(),
  keys: FreeKeysSchema,
});

/** One real tiny request to a provider through the hub. */
export const FreeKeyTestSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative().nullable(),
  /** What the hub said, or the exact fix. Never a key. */
  message: z.string(),
});

export const FreeKeyOrderInputSchema = z.object({ order: z.array(z.enum(FREE_KEY_PROVIDER_IDS)).min(1).max(FREE_KEY_PROVIDER_IDS.length) });

export const FreeKeyImportInputSchema = z.object({
  items: z.array(FreeKeyInputSchema.extend({ provider: z.enum(FREE_KEY_PROVIDER_IDS) })).min(1).max(30),
});

export const IMPORT_STATUSES = ["saved", "duplicate", "limit", "needs_account_id", "no_key_needed"] as const;

/** The result of a bulk import: what happened to each line, by provider and never by key. */
export const FreeKeyImportedSchema = FreeKeySavedSchema.extend({
  results: z.array(z.object({ provider: z.enum(FREE_KEY_PROVIDER_IDS), status: z.enum(IMPORT_STATUSES) })),
});

export type TaskTest = z.infer<typeof TaskTestSchema>;
export type FreeKeyImported = z.infer<typeof FreeKeyImportedSchema>;
export type FreeKeyTest = z.infer<typeof FreeKeyTestSchema>;
export type FreeKeyOrderInput = z.infer<typeof FreeKeyOrderInputSchema>;
export type FreeKeyImportInput = z.infer<typeof FreeKeyImportInputSchema>;
export type VerifiedModel = z.infer<typeof VerifiedModelSchema>;
export type FreeKeyItem = z.infer<typeof FreeKeyItemSchema>;
export type FreeKeyRow = z.infer<typeof FreeKeyRowSchema>;
export type FreeKeys = z.infer<typeof FreeKeysSchema>;
export type FreeKeyInput = z.infer<typeof FreeKeyInputSchema>;
export type FreeKeySaved = z.infer<typeof FreeKeySavedSchema>;

/** The last task test per budget source id. */
export const SourceTestsSchema = z.record(z.string(), TaskTestSchema);
export type SourceTests = z.infer<typeof SourceTestsSchema>;
