import { z } from "zod";

import { FREE_KEY_PROVIDER_IDS, MAX_KEYS_PER_PROVIDER } from "../free-key-providers";

export const FREE_KEY_STATES = ["no_key", "ready", "cooling", "exhausted", "unhealthy", "unknown"] as const;

export const FREE_KEY_ENTRY_STATES = ["ready", "cooling", "invalid", "disabled", "unknown"] as const;

const SlotSchema = z.number().int().min(1).max(MAX_KEYS_PER_PROVIDER);

/** One saved key of a provider. Only its slot and last 4 characters: never the key. */
export const FreeKeyEntrySchema = z.object({
  slot: SlotSchema,
  last4: z.string(),
  /** What llm-hub reports for this key. `disabled` is the owner's switch: the key is on this host only. */
  state: z.enum(FREE_KEY_ENTRY_STATES),
  /** Seconds until a cooling key is used again, or null. */
  coolingSeconds: z.number().int().nonnegative().nullable(),
});

/** One provider row. It never carries a key: only whether a key file exists on the host. */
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
  /** Every saved key in slot order, with its own state. */
  keys: z.array(FreeKeyEntrySchema),
  models: z.number().int().nonnegative().nullable(),
  /** Seconds until a cooling provider is tried again, or null. */
  coolingSeconds: z.number().int().nonnegative().nullable(),
  /** One sentence the owner needs, or an empty string. */
  note: z.string(),
});

export const FreeKeysSchema = z.object({
  /** `down` when /api/free/status of the in-cluster llm-hub did not answer: rows then show `unknown`. */
  hub: z.enum(["ready", "down"]),
  rows: z.array(FreeKeyRowSchema),
});

export const FreeKeyInputSchema = z.object({
  key: z.string().trim().min(8).max(512).regex(/^[\x21-\x7e]+$/, "must be one token without spaces"),
  /** The slot to fill or replace. Without it the key goes to the first free slot. */
  slot: SlotSchema.optional(),
  /** Cloudflare only: letters and digits. */
  accountId: z.string().trim().regex(/^[A-Za-z0-9]{1,64}$/, "letters and digits only").optional(),
});

export const FreeKeyDisableInputSchema = z.object({ disabled: z.boolean() });

/** What happened to a saved key, step by step. A step that failed names the cause and never the key. */
export const FreeKeySavedSchema = z.object({
  file: z.literal(true),
  secret: z.boolean(),
  /** The rolling restart of the in-cluster llm-hub was started. The new pod needs about 20 s, so `keys` may still show the old state. */
  restarted: z.boolean(),
  error: z.string(),
  keys: FreeKeysSchema,
});

export type FreeKeyEntry = z.infer<typeof FreeKeyEntrySchema>;
export type FreeKeyDisableInput = z.infer<typeof FreeKeyDisableInputSchema>;
export type FreeKeyRow = z.infer<typeof FreeKeyRowSchema>;
export type FreeKeys = z.infer<typeof FreeKeysSchema>;
export type FreeKeyInput = z.infer<typeof FreeKeyInputSchema>;
export type FreeKeySaved = z.infer<typeof FreeKeySavedSchema>;
