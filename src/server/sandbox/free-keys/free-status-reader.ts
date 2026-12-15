import { FREE_KEY_PROVIDERS, type FreeKeyPolicy } from "../../../shared/free-key-providers";
import { VERIFIED_MODEL_STATES, type FreeKeyRow, type VerifiedModel } from "../../../shared/dto/sandbox-free-keys";

const TIMEOUT_MS = 5_000;
const STATES = new Set(["no_key", "ready", "cooling", "exhausted", "unhealthy", "no_working_model"]);

interface HubRow {
  readonly provider?: unknown;
  readonly data_policy?: unknown;
  readonly state?: unknown;
  readonly models?: unknown;
  readonly cooled_until_ms?: unknown;
  readonly enabled?: unknown;
  readonly keys?: unknown;
  readonly cooldown_reason?: unknown;
  readonly models_verified?: unknown;
  readonly candidate_count?: unknown;
  readonly verified_count?: unknown;
  readonly verification?: unknown;
  readonly probing?: unknown;
  readonly reason?: unknown;
}

export interface HubKey {
  readonly last4: string;
  readonly state: "ready" | "cooling" | "invalid";
  readonly coolingSeconds: number | null;
}

export type HubStatusRow = Pick<FreeKeyRow, "dataPolicy" | "state" | "models" | "coolingSeconds" | "cooldownReason" | "cooledUntilMs" | "verification" | "candidateCount" | "verifiedCount" | "probing" | "verificationReason" | "models_verified"> & { readonly enabled: boolean; readonly keys: HubKey[] };

export interface HubRows {
  readonly hub: "ready" | "down";
  readonly rows: Map<string, HubStatusRow>;
  /** Hub preset names in the saved order, empty when none is saved. */
  readonly order: string[];
}

/** Reads GET /api/free/status of the in-cluster llm-hub on the loopback forward. Never throws. */
export async function readFreeStatus(baseUrl: string, request: typeof fetch = fetch, now: () => number = Date.now): Promise<HubRows> {
  const rows: HubRows["rows"] = new Map();
  const order: string[] = [];
  try {
    const res = await request(`${baseUrl}/api/free/status`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { hub: "down", rows, order };
    const body = (await res.json()) as { providers?: HubRow[]; order?: unknown };
    if (Array.isArray(body.order)) order.push(...body.order.filter((name): name is string => typeof name === "string"));
    for (const row of body.providers ?? []) {
      if (typeof row.provider !== "string") continue;
      const models = Array.isArray(row.models) ? row.models.length : null;
      const until = typeof row.cooled_until_ms === "number" ? secondsLeft(row.cooled_until_ms, now()) : null;
      rows.set(row.provider, {
        dataPolicy: policyOf(row.data_policy),
        state: typeof row.state === "string" && STATES.has(row.state) ? (row.state as FreeKeyRow["state"]) : "unknown",
        models,
        coolingSeconds: until,
        cooldownReason: typeof row.cooldown_reason === "string" ? row.cooldown_reason.slice(0, 200) : "",
        cooledUntilMs: typeof row.cooled_until_ms === "number" && row.cooled_until_ms > 1e12 ? row.cooled_until_ms : null,
        enabled: row.enabled === true,
        keys: hubKeys(row.keys),
        verification: row.verification === "verified" || row.verification === "unprobed" || row.verification === "no_working_model" ? row.verification : "unknown",
        candidateCount: count(row.candidate_count),
        verifiedCount: count(row.verified_count),
        probing: row.probing === true,
        verificationReason: reasonText(row.reason),
        models_verified: verifiedModels(row.models_verified),
      });
    }
    return { hub: "ready", rows, order };
  } catch {
    return { hub: "down", rows, order };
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

function hubKeys(value: unknown): HubKey[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: { last4?: unknown; state?: unknown; cooling_seconds?: unknown }) => {
    if (typeof item.last4 !== "string") return [];
    const state = item.state === "cooling" || item.state === "invalid" ? item.state : "ready";
    const seconds = typeof item.cooling_seconds === "number" ? Math.max(0, Math.ceil(item.cooling_seconds)) : null;
    return [{ last4: item.last4, state, coolingSeconds: state === "cooling" ? seconds : null } satisfies HubKey];
  });
}

const MODEL_STATES = new Set<string>(VERIFIED_MODEL_STATES);

function count(value: unknown): number {
  return typeof value === "number" && value >= 0 ? Math.floor(value) : 0;
}

function reasonText(value: unknown): string {
  const text = (value as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text.slice(0, 300) : "";
}

function verifiedModels(value: unknown): VerifiedModel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: Record<string, unknown>) => {
    if (typeof item.model !== "string" || typeof item.state !== "string" || !MODEL_STATES.has(item.state)) return [];
    return [{
      model: item.model,
      state: item.state as VerifiedModel["state"],
      standing: typeof item.standing === "string" ? item.standing : "",
      latencyMs: typeof item.latency_ms === "number" ? item.latency_ms : null,
      tools: typeof item.tools === "boolean" ? item.tools : null,
      probedAtMs: typeof item.probed_at_ms === "number" ? item.probed_at_ms : null,
      detail: typeof item.detail === "string" ? item.detail.slice(0, 200) : "",
    } satisfies VerifiedModel];
  });
}
