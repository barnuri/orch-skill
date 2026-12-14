import { FREE_KEY_PROVIDERS, type FreeKeyPolicy } from "../../../shared/free-key-providers";
import type { FreeKeyRow } from "../../../shared/dto/sandbox-free-keys";

const TIMEOUT_MS = 5_000;
const STATES = new Set(["no_key", "ready", "cooling", "exhausted", "unhealthy"]);

interface HubRow {
  readonly provider?: unknown;
  readonly data_policy?: unknown;
  readonly state?: unknown;
  readonly models?: unknown;
  readonly cooled_until_ms?: unknown;
  readonly enabled?: unknown;
  readonly keys?: unknown;
}

/** One key as llm-hub reports it: the last 4 characters and the state. llm-hub never returns the key. */
export interface HubKey {
  readonly last4: string;
  readonly state: "ready" | "cooling" | "invalid";
  readonly coolingSeconds: number | null;
}

const KEY_STATES = new Set(["ready", "cooling", "invalid"]);

function hubKeys(value: unknown): HubKey[] {
  if (!Array.isArray(value)) return [];
  const keys: HubKey[] = [];
  for (const item of value as Record<string, unknown>[]) {
    if (typeof item.last4 !== "string" || typeof item.state !== "string" || !KEY_STATES.has(item.state)) continue;
    const seconds = typeof item.cooling_seconds === "number" ? item.cooling_seconds : 0;
    keys.push({ last4: item.last4, state: item.state as HubKey["state"], coolingSeconds: item.state === "cooling" ? seconds : null });
  }
  return keys;
}

export type HubStatusRow = Pick<FreeKeyRow, "dataPolicy" | "state" | "models" | "coolingSeconds"> & { readonly enabled: boolean; readonly keys: readonly HubKey[] };

export interface HubRows {
  readonly hub: "ready" | "down";
  readonly rows: Map<string, HubStatusRow>;
}

/** Reads GET /api/free/status of the in-cluster llm-hub on the loopback forward. Never throws. */
export async function readFreeStatus(baseUrl: string, request: typeof fetch = fetch, now: () => number = Date.now): Promise<HubRows> {
  const rows: HubRows["rows"] = new Map();
  try {
    const res = await request(`${baseUrl}/api/free/status`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { hub: "down", rows };
    const body = (await res.json()) as { providers?: HubRow[] };
    for (const row of body.providers ?? []) {
      if (typeof row.provider !== "string") continue;
      const models = Array.isArray(row.models) ? row.models.length : null;
      const until = typeof row.cooled_until_ms === "number" ? secondsLeft(row.cooled_until_ms, now()) : null;
      rows.set(row.provider, {
        dataPolicy: policyOf(row.data_policy),
        state: typeof row.state === "string" && STATES.has(row.state) ? (row.state as FreeKeyRow["state"]) : "unknown",
        models,
        coolingSeconds: until,
        enabled: row.enabled === true,
        keys: hubKeys(row.keys),
      });
    }
    return { hub: "ready", rows };
  } catch {
    return { hub: "down", rows };
  }
}

function policyOf(value: unknown): FreeKeyPolicy {
  return value === "no-train" ? "no-train" : "may-train";
}

export function defaultPolicyOf(hubName: string): FreeKeyPolicy {
  return FREE_KEY_PROVIDERS.find((provider) => provider.hub === hubName)?.defaultPolicy ?? "may-train";
}

/** The hub reports a cooldown as an epoch time in ms. A small number is read as the time left in ms. */
function secondsLeft(value: number, nowMs: number): number {
  const left = value > 1e12 ? value - nowMs : value;
  return Math.max(0, Math.ceil(left / 1000));
}
