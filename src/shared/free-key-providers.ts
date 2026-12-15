/** The free model providers the Sandbox Setup page can take a key for. Order is the order of the rows. */
export const FREE_KEY_PROVIDER_IDS = ["groq", "gemini", "cloudflare", "zen", "cerebras", "mistral", "openrouter", "kilo", "zai", "nvidia", "cohere", "ovh", "regolo", "freeinference"] as const;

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
  { id: "gemini", hub: "gemini", name: "Google Gemini (AI Studio)", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
  { id: "cloudflare", hub: "cloudflare", name: "Cloudflare Workers AI", defaultPolicy: "no-train", needsKey: true, needsAccountId: true },
  { id: "zen", hub: "zen", name: "OpenCode Zen", defaultPolicy: "no-train", needsKey: true, needsAccountId: false },
  { id: "cerebras", hub: "cerebras", name: "Cerebras", defaultPolicy: "no-train", needsKey: true, needsAccountId: false },
  { id: "mistral", hub: "mistral", name: "Mistral", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
  { id: "openrouter", hub: "openrouter-free", name: "OpenRouter (:free)", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
  { id: "kilo", hub: "kilo", name: "Kilo", defaultPolicy: "may-train", needsKey: false, needsAccountId: false },
  { id: "zai", hub: "zai", name: "Z.ai (GLM Flash)", defaultPolicy: "no-train", needsKey: true, needsAccountId: false },
  { id: "nvidia", hub: "nvidia", name: "NVIDIA NIM", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
  { id: "cohere", hub: "cohere", name: "Cohere (trial)", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
  { id: "ovh", hub: "ovh", name: "OVHcloud AI Endpoints", defaultPolicy: "no-train", needsKey: false, needsAccountId: false },
  { id: "regolo", hub: "regolo", name: "Regolo AI (30-day trial)", defaultPolicy: "no-train", needsKey: true, needsAccountId: false },
  { id: "freeinference", hub: "freeinference", name: "FreeInference (Harvard)", defaultPolicy: "may-train", needsKey: true, needsAccountId: false },
];

/** The file name in the agent-sandbox secrets directory, and the key in the Secret llm-hub-provider-keys. */
export function keyFileName(id: FreeKeyProviderId): string {
  return `${id}-api-key`;
}

export const ACCOUNT_ID_FILE = "cloudflare-account-id";

export function isFreeKeyProviderId(value: string): value is FreeKeyProviderId {
  return (FREE_KEY_PROVIDER_IDS as readonly string[]).includes(value);
}
