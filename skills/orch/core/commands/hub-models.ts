// `model sync-hub`: reads the llm-hub model list (GET <LLM_HUB_URL>/v1/models) and adds the chat-capable
// models to the catalog and to the opencode provider config of every profile that allows any model. It also
// refreshes the limit and cost of the hub models every profile already declares.
// Writes only through profilesCommit, like the other profile subcommands.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orchHome, paths } from "../state/home.ts";
import { ensureHome, profilesCommit } from "../state/profiles.ts";

const err = (s: string, code: number): number => (process.stderr.write(s), code);
const out = (s: string): number => (s !== "" && process.stdout.write(s), 0);

export const SYNC_HUB_USAGE = "dispatch.ts model sync-hub\n";

// Hub ids that are not chat models (embeddings, speech, video, safety classifiers, image generation).
const NON_CHAT = /embed|whisper|parakeet|ivrit|marengo|pegasus|rerank|tts|transcri|moderat|safeguard|image|dall|sora|flux|stable-diffusion|canvas|reel/i;
const CONTEXT = 200000;
const OUTPUT = 32768;
/** Tag on a catalog model whose "hub/<id>" slug the hub does not list. The server's chat pickers hide it. */
export const UNSERVED_TAG = "hub-unserved";
// Same rule as the user-scope gen-llm-hub-provider.py: limit.context keeps the real window, and a window above
// BIG_WINDOW gets the compaction cap in limit.input. opencode sizes the compaction summary from limit.context minus
// the prompt, so a context capped below the real window clamps the summary of a large prompt to 1,024 tokens.
export const WINDOW_CAP = 200000;
const BIG_WINDOW = 800000;

export interface HubModel {
  id: string;
  context_window?: number;
  max_output_tokens?: number;
  llm_hub_price?: { input_usd_per_1m?: number; output_usd_per_1m?: number; cache_read_usd_per_1m?: number; cache_write_usd_per_1m?: number } | null;
}

/** The opencode provider entry for one hub model: real window, compaction cap, and price (opencode records $0 without it). */
export function hubProviderEntry(m: HubModel): { id: string; limit: { context: number; output: number; input?: number }; cost?: Record<string, number> } {
  const ctx = typeof m.context_window === "number" && m.context_window > 0 ? m.context_window : CONTEXT;
  const out = typeof m.max_output_tokens === "number" && m.max_output_tokens > 0 ? m.max_output_tokens : OUTPUT;
  const limit: { context: number; output: number; input?: number } = { context: ctx, output: out };
  if (ctx > BIG_WINDOW) limit.input = Math.min(ctx, WINDOW_CAP);
  const p = m.llm_hub_price;
  const entry: ReturnType<typeof hubProviderEntry> = { id: m.id, limit };
  if (p?.input_usd_per_1m) {
    entry.cost = { input: p.input_usd_per_1m, output: p.output_usd_per_1m ?? 0, cache_read: p.cache_read_usd_per_1m ?? 0, cache_write: p.cache_write_usd_per_1m ?? 0 };
  }
  return entry;
}

/**
 * Refresh the hub provider models of one OPENCODE_CONFIG_CONTENT: every existing entry gets the hub's limit and
 * cost (its id and other fields stay), and with addMissing every chat model gets an entry. Returns the changed count.
 */
export function refreshHubModels(models: Record<string, any>, hub: Map<string, HubModel>, addMissing: boolean): number {
  let n = 0;
  for (const [key, entry] of Object.entries(models)) {
    const m = hub.get(String(entry?.id ?? key));
    if (!m) continue;
    const fresh = hubProviderEntry(m);
    const next = { ...entry, limit: fresh.limit, ...(fresh.cost ? { cost: fresh.cost } : {}) };
    if (JSON.stringify(next) !== JSON.stringify(entry)) {
      models[key] = next;
      n++;
    }
  }
  if (!addMissing) return n;
  for (const [id, m] of hub) {
    const modelKey = hubSlug(id).slice("hub/".length);
    if (models[modelKey] === undefined) {
      models[modelKey] = hubProviderEntry(m);
      n++;
    }
  }
  return n;
}

export function isChatModel(id: string): boolean {
  return !NON_CHAT.test(id);
}

// The hub's own name for a model: opencode's `-m hub/<rest>` sends <rest> to the hub.
export function hubSlug(id: string): string {
  return id.startsWith("hub/") ? id : `hub/${id}`;
}

// The catalog key for a hub model: "hub-" plus the slug, with characters outside [A-Za-z0-9._-] turned to "-".
export function hubCatalogKey(slug: string): string {
  return `hub-${slug.replace(/^hub\//, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

function hubEnv(home: string): { url: string; key: string } | null {
  let text: string;
  try {
    text = readFileSync(join(home, "env"), "utf8");
  } catch {
    return null;
  }
  const read = (name: string): string => {
    const line = text.split("\n").find((l) => l.startsWith(`${name}=`));
    return line === undefined ? "" : line.slice(name.length + 1).trim();
  };
  const url = read("LLM_HUB_URL").replace(/\/+$/, "");
  return url === "" ? null : { url, key: read("LLM_HUB_KEY") };
}

async function fetchHubModels(url: string, key: string): Promise<HubModel[]> {
  const res = await fetch(`${url}/v1/models`, {
    headers: key === "" ? {} : { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`hub answered HTTP ${res.status}`);
  const body = (await res.json()) as { data?: Array<Record<string, unknown>> };
  return (body.data ?? []).filter((m): m is HubModel & Record<string, unknown> => typeof m?.id === "string") as HubModel[];
}

export async function modelSyncHub(args: string[]): Promise<number> {
  if (args.length > 0) return err(SYNC_HUB_USAGE, 2);
  const home = orchHome();
  if (!(await ensureHome(home))) return 1;
  const env = hubEnv(home);
  if (env === null) return err("model sync-hub: LLM_HUB_URL is not set in the orch env file\n", 1);
  let listed: HubModel[];
  try {
    listed = await fetchHubModels(env.url, env.key);
  } catch (e) {
    return err(`model sync-hub: ${(e as Error).message}\n`, 1);
  }
  const ids = listed.map((m) => m.id);
  const chat = [...new Set(ids.filter(isChatModel))].sort();
  const chatModels = new Map(listed.filter((m) => isChatModel(m.id)).map((m) => [m.id, m] as const));
  const doc: any = await Bun.file(paths.profiles(home)).json();
  doc.models ??= {};

  let added = 0;
  for (const id of chat) {
    const slug = hubSlug(id);
    const key = hubCatalogKey(slug);
    if (doc.models[key] === undefined) {
      doc.models[key] = { slug, harnesses: ["opencode"], description: `llm-hub ${id}`, tags: ["hub", "hub-discovered"] };
      added++;
    }
  }

  // An opencode catalog model routed to the hub ("hub/<id>") that the hub no longer lists gets the UNSERVED_TAG,
  // so the chat pickers hide it; the tag comes off when the hub lists the id again.
  const served = new Set(ids.map(hubSlug));
  let unserved = 0;
  for (const spec of Object.values<any>(doc.models)) {
    if (typeof spec?.slug !== "string" || !spec.slug.startsWith("hub/") || !(spec.harnesses ?? []).includes("opencode")) continue;
    const tags: string[] = Array.isArray(spec.tags) ? spec.tags : [];
    const missing = !served.has(spec.slug);
    if (missing && !tags.includes(UNSERVED_TAG)) {
      spec.tags = [...tags, UNSERVED_TAG];
    } else if (!missing && tags.includes(UNSERVED_TAG)) {
      spec.tags = tags.filter((t) => t !== UNSERVED_TAG);
    }
    if (missing) unserved++;
  }

  let profilesUpdated = 0;
  let providerAdded = 0;
  for (const p of Object.values<any>(doc.profiles ?? {})) {
    const raw = p.env?.OPENCODE_CONFIG_CONTENT;
    if (typeof raw !== "string") continue;
    let cfg: any;
    try {
      cfg = JSON.parse(raw);
    } catch {
      continue;
    }
    const hub = cfg?.provider?.hub;
    if (hub?.options?.baseURL !== "{env:LLM_HUB_V1_URL}") continue;
    hub.models ??= {};
    const addAll = Array.isArray(p.allowed_models) && p.allowed_models.includes("*");
    const n = refreshHubModels(hub.models, chatModels, addAll);
    if (n > 0) {
      p.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(cfg);
      providerAdded += n;
      profilesUpdated++;
    }
  }

  profilesCommit(home, doc);
  return out(
    `model sync-hub: ${ids.length} hub models, ${chat.length} chat-capable, ${added} new catalog entries, ` +
      `${providerAdded} provider entries added or refreshed in ${profilesUpdated} profiles, ${unserved} catalog models not served\n`,
  );
}
