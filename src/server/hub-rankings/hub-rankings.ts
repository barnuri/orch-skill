import type { HubRank } from "../../shared/hub-rank";
import { profileEnvSource } from "../chats/options";

export { rankKey, rankOf, type HubRank } from "../../shared/hub-rank";

const TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 5_000;

export interface HubRankings {
  /** The hub base URL asked, or null when `LLM_HUB_URL` is not set. Never carries the key. */
  readonly hub: string | null;
  readonly ok: boolean;
  readonly error: string | null;
  readonly generated: string | null;
  readonly fetchedAt: string | null;
  readonly models: readonly HubRank[];
}

/** Reads `GET /api/rankings` of the hub named by `LLM_HUB_URL` (process env, then `<home>/env`), cached for 10 minutes. */
export class HubRankingsReader {
  private cache: { at: number; value: HubRankings } | null = null;

  constructor(
    private readonly home: string,
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async read(force = false): Promise<HubRankings> {
    if (!force && this.cache !== null && this.now() - this.cache.at < TTL_MS) return this.cache.value;
    const value = await this.fetch();
    if (value.ok || this.cache === null) this.cache = { at: this.now(), value };
    else this.cache = { at: this.now(), value: { ...this.cache.value, ok: false, error: value.error } };
    return this.cache.value;
  }

  private async fetch(): Promise<HubRankings> {
    const vars = profileEnvSource(this.home, "");
    const hub = (vars["LLM_HUB_URL"] ?? "").replace(/\/+$/, "").replace(/\/v1$/, "");
    const empty = { generated: null, fetchedAt: null, models: [] };
    if (hub === "") return { hub: null, ok: false, error: "LLM_HUB_URL is not set", ...empty };
    const key = vars["LLM_HUB_KEY"] ?? vars["LLM_HUB_API_KEY"] ?? "";
    try {
      const response = await this.request(`${hub}/api/rankings`, { headers: key === "" ? {} : { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 404) return { hub, ok: false, error: "this hub has no /api/rankings yet (update llm-hub)", ...empty };
      if (!response.ok) return { hub, ok: false, error: `the hub answered HTTP ${response.status}`, ...empty };
      const body = (await response.json()) as { generated?: unknown; models?: unknown };
      const models = (Array.isArray(body.models) ? body.models : [])
        .map((m: Record<string, unknown>) => ({ id: String(m["id"] ?? ""), key: String(m["key"] ?? ""), rank: Number(m["rank"]), composite: Number(m["composite"]) }))
        .filter((m) => m.id !== "" && Number.isFinite(m.rank));
      return { hub, ok: true, error: null, generated: typeof body.generated === "string" ? body.generated : null, fetchedAt: new Date(this.now()).toISOString(), models };
    } catch {
      return { hub, ok: false, error: "the hub did not answer", ...empty };
    }
  }
}
