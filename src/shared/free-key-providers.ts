/** The free model providers the Sandbox Setup page can take a key for. Order is the order of the rows. */
export const FREE_KEY_PROVIDER_IDS = ["groq", "cloudflare", "zen", "cerebras", "mistral", "openrouter", "kilo"] as const;

export type FreeKeyProviderId = (typeof FREE_KEY_PROVIDER_IDS)[number];
export type FreeKeyPolicy = "no-train" | "may-train";

export interface FreeKeyProvider {
  readonly id: FreeKeyProviderId;
  /** The preset name llm-hub uses in /api/free/status. */
  readonly hub: string;
  readonly name: string;
  /** Used when the hub does not answer. The hub's own value wins. */
  readonly defaultPolicy: FreeKeyPolicy;
  /** False for a provider whose free models work without a key. */
  readonly needsKey: boolean;
  /** True when the base URL needs the account id as well as the key. */
  readonly needsAccountId: boolean;
}

export const FREE_KEY_PROVIDERS: readonly FreeKeyProvider[] = [
  { id: "groq", hub: "groq", name: "Groq", defaultPolicy: "no-train", needsKey: true, needsAccountId: false },
  { id: "cloudflare", hub: "cloudflare", name: "Cloudflare Workers AI", defaultPolicy: "no-train", needsKey: true, needsAccountId: true },
  { id: "zen", hub: "zen", name: "OpenCode Zen", defaultPolicy: "no-train", needsKey: true, needsAccountId: false },
  { id: "cerebras", hub: "cerebras", name: "Cerebras", defaultPolicy: "no-train", needsKey: true, needsAccountId: false },
  { id: "mistral", hub: "mistral", name: "Mistral", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
  { id: "openrouter", hub: "openrouter-free", name: "OpenRouter (:free)", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
  { id: "kilo", hub: "kilo", name: "Kilo", defaultPolicy: "may-train", needsKey: false, needsAccountId: false },
];

/** The most keys one provider holds. The chart and llm-hub both read this many (`<id>-api-key`, then `-2` to `-5`). */
export const MAX_KEYS_PER_PROVIDER = 5;

/** A key the owner switched off keeps its file under this suffix and leaves the Secret. */
export const DISABLED_SUFFIX = ".disabled";

/** The file name in the agent-sandbox secrets directory, and the key in the Secret llm-hub-provider-keys. Slot 1 has no number. */
export function keyFileName(id: FreeKeyProviderId, slot = 1): string {
  return slot === 1 ? `${id}-api-key` : `${id}-api-key-${slot}`;
}

export const ACCOUNT_ID_FILE = "cloudflare-account-id";

export function isFreeKeyProviderId(value: string): value is FreeKeyProviderId {
  return (FREE_KEY_PROVIDER_IDS as readonly string[]).includes(value);
}
