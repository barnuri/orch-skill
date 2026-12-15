import type { FreeKeyProviderId } from "../../../shared/free-key-providers";

export interface ImportLine {
  readonly provider: FreeKeyProviderId;
  /** Kept in memory until the owner confirms. Never rendered. */
  readonly key: string;
  readonly last4: string;
  readonly accountId?: string;
}

export interface ParsedImport {
  readonly lines: ImportLine[];
  /** Lines that named no known provider. Counted, never echoed. */
  readonly unknown: number;
}

/** Variable and provider names that map to a provider, lower case with no separators. */
const ALIASES: Readonly<Record<string, FreeKeyProviderId>> = {
  groq: "groq", groqapikey: "groq",
  gemini: "gemini", geminiapikey: "gemini", googleapikey: "gemini", googleaistudio: "gemini", aistudio: "gemini",
  cloudflare: "cloudflare", cloudflareapitoken: "cloudflare", cloudflareapikey: "cloudflare", cfapitoken: "cloudflare",
  zen: "zen", opencodezen: "zen", zenapikey: "zen",
  cerebras: "cerebras", cerebrasapikey: "cerebras",
  mistral: "mistral", mistralapikey: "mistral",
  openrouter: "openrouter", openrouterapikey: "openrouter",
  kilo: "kilo", kiloapikey: "kilo",
  zai: "zai", zaiapikey: "zai", zhipu: "zai", glm: "zai", zaikey: "zai",
  nvidia: "nvidia", nvidiaapikey: "nvidia", nvidianim: "nvidia", nimapikey: "nvidia",
  cohere: "cohere", cohereapikey: "cohere", coheretrial: "cohere",
  regolo: "regolo", regoloapikey: "regolo", regolokey: "regolo",
  freeinference: "freeinference", freeinferenceapikey: "freeinference",
};

/** Key prefixes that name a provider when a line holds only the key. */
const PREFIXES: ReadonlyArray<readonly [string, FreeKeyProviderId]> = [
  ["gsk_", "groq"], ["AIza", "gemini"], ["csk-", "cerebras"], ["sk-or-", "openrouter"], ["nvapi-", "nvidia"],
];

const ACCOUNT_NAMES = new Set(["cloudflareaccountid", "cfaccountid", "cloudflareaccount"]);
const TOKEN = /^[\x21-\x7e]{8,512}$/;

function normal(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function unquote(value: string): string {
  const trimmed = value.trim();
  const quote = trimmed[0];
  return (quote === '"' || quote === "'") && trimmed.endsWith(quote) && trimmed.length >= 2 ? trimmed.slice(1, -1) : trimmed;
}

function providerOf(name: string): FreeKeyProviderId | null {
  return ALIASES[normal(name)] ?? null;
}

/**
 * Reads a pasted block locally. Accepts `KEY=value`, `export KEY=value`, `provider: key`, `provider key`
 * and a bare key with a known prefix. Comments and blank lines are skipped. Nothing leaves the browser here.
 */
export function parseImport(text: string): ParsedImport {
  const lines: ImportLine[] = [];
  let unknown = 0;
  let accountId: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (line === "" || line.startsWith("#")) continue;
    const split = /^([^=:\s]+)\s*[=:\s]\s*(.+)$/.exec(line);
    const name = split?.[1];
    const value = unquote(split?.[2] ?? line);
    if (name !== undefined && ACCOUNT_NAMES.has(normal(name))) {
      accountId = value;
      continue;
    }
    const provider = name === undefined ? null : providerOf(name);
    const byPrefix = split === null ? PREFIXES.find(([prefix]) => line.startsWith(prefix))?.[1] ?? null : null;
    const target = provider ?? byPrefix;
    if (target === null || !TOKEN.test(value)) {
      unknown += 1;
      continue;
    }
    lines.push({ provider: target, key: value, last4: value.slice(-4) });
  }
  const withAccount = accountId === undefined ? lines : lines.map((item) => (item.provider === "cloudflare" ? { ...item, accountId } : item));
  return { lines: withAccount, unknown };
}
