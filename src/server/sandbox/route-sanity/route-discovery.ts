import { FREE_KEY_PROVIDERS } from "../../../shared/free-key-providers";
import { BudgetViewSchema, type BudgetView } from "../../../shared/dto/sandbox";
import { sanitizeReason, type RouteCandidate } from "../../../shared/route-sanity";
import { forwardToDispatcher } from "../proxy";
import { LlmHubProbe } from "../llm-hub-probe";
import { readFreeStatus, type HubRows } from "../free-keys/free-status-reader";

/** Harness logins the owner budget lists. The runner supports none of them yet: they show as unsupported. */
export const LOGIN_HARNESSES = ["kilo", "cline", "copilot-cli"] as const;

export interface DiscoverySources {
  /** The owner sandbox budget (`GET /budget` on the dispatcher). Null = unavailable: every combo fails closed. */
  readonly budget: BudgetView | null;
  /** The configured hub (`/api/free/status`). Null = hub did not answer. */
  readonly hub: HubRows | null;
  /** Why the budget read failed (sanitized dispatcher reason). Only meaningful when `budget` is null. */
  readonly budgetReason?: string | null;
  /** Runtime environment. The host only proxies to the dispatcher; it never executes a probe. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The dispatcher's own free-eligible combos (`GET /route-probe/eligible`). Undefined = not checked, null = read failed (every hub and native combo fails closed). */
  readonly eligible?: readonly EligibleCombo[] | null;
}

export interface EligibleCombo {
  readonly harness: string;
  readonly route: string;
  readonly provider: string;
  readonly model: string;
}

/** Reads the combos the dispatcher accepts for a probe. Any failure or bad shape is null. */
export async function readEligible(home: string, fetcher?: typeof fetch): Promise<EligibleCombo[] | null | undefined> {
  try {
    const res = await forwardToDispatcher({
      home,
      method: "GET",
      path: "/route-probe/eligible",
      ...(fetcher === undefined ? {} : { fetcher }),
    });
    // A dispatcher without the endpoint (404) cannot confirm eligibility: fail closed, never enable unsupported options.
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const body = (await res.json()) as { eligible?: unknown };
    if (!Array.isArray(body.eligible)) return null;
    const ok = (x: unknown): x is EligibleCombo =>
      typeof x === "object" &&
      x !== null &&
      ["harness", "route", "provider", "model"].every((k) => typeof (x as Record<string, unknown>)[k] === "string");
    return body.eligible.filter(ok);
  } catch {
    return null;
  }
}

export type SourceReader = () => Promise<DiscoverySources>;

/** Reads the real owner budget over the dispatcher with the server token. Any failure is null. */
export async function readBudget(home: string, fetcher?: typeof fetch): Promise<BudgetView | null> {
  return (await readBudgetResult(home, fetcher)).budget;
}

/** Like readBudget, with the sanitized dispatcher reason when the read fails. */
export async function readBudgetResult(
  home: string,
  fetcher?: typeof fetch,
): Promise<{ budget: BudgetView | null; reason: string | null }> {
  try {
    const res = await forwardToDispatcher({
      home,
      method: "GET",
      path: "/budget",
      ...(fetcher === undefined ? {} : { fetcher }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      const detail = typeof body?.error === "string" ? `: ${body.error}` : "";
      return { budget: null, reason: sanitizeReason(`owner budget unavailable (dispatcher ${res.status}${detail})`) };
    }
    const parsed = BudgetViewSchema.safeParse(await res.json());
    return parsed.success
      ? { budget: parsed.data, reason: null }
      : { budget: null, reason: "owner budget unavailable (unexpected dispatcher reply)" };
  } catch {
    return { budget: null, reason: "owner budget unavailable (dispatcher unreachable)" };
  }
}

export function defaultSources(
  home: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetcher?: typeof fetch,
): SourceReader {
  return async () => {
    const hub = await readFreeStatus(new LlmHubProbe({ env }).url(), fetcher);
    const { budget, reason } = await readBudgetResult(home, fetcher);
    const eligible = await readEligible(home, fetcher);
    return { budget, budgetReason: reason, hub: hub.hub === "ready" ? hub : null, env, eligible };
  };
}

const candidate = (c: Omit<RouteCandidate, "free" | "unavailableReason">, reason: string | null): RouteCandidate => ({
  ...c,
  free: true,
  unavailableReason: reason,
});

function hubModelId(hub: string, model: string): string {
  return model.startsWith(`${hub}/`) ? model : `${hub}/${model}`;
}

/**
 * Builds the combo list from real sources only: every verified model the configured hub lists, every
 * native row of the owner budget and the harness logins. A combo whose source is missing, not ready or
 * not supported by the runner is unavailable with a reason. Without a budget every combo is unavailable.
 */
export function buildCandidates(s: DiscoverySources): RouteCandidate[] {
  const eligible = s.eligible;
  // A combo the dispatcher would answer 422 for is unavailable here with a reason; this never makes one available.
  const gateEligible = (
    reason: string | null,
    c: { harness: string; route: string; provider: string; model: string },
  ): string | null => {
    if (reason !== null || eligible === undefined) return reason;
    if (eligible === null)
      return "dispatcher eligibility unavailable (no /route-probe/eligible endpoint or read failed): cannot confirm this combo is supported";
    return eligible.some(
      (e) => e.harness === c.harness && e.route === c.route && e.provider === c.provider && e.model === c.model,
    )
      ? null
      : "not eligible on the dispatcher now (free-only: needs a saved key and the provider's served model)";
  };
  const out: RouteCandidate[] = [];
  const base = s.budget === null ? (s.budgetReason ?? "owner budget unavailable") : null;
  const sourceState = new Map((s.budget?.sources ?? []).map((x) => [x.id, x.state] as const));
  for (const p of FREE_KEY_PROVIDERS) {
    const row = s.hub?.rows.get(p.hub);
    const verified = (row?.models_verified ?? []).filter((m) => m.state === "works");
    const gate =
      base ??
      (s.hub === null
        ? "hub unavailable"
        : row === undefined || !row.enabled
          ? "provider not configured in the hub"
          : p.needsKey && row.keys.length === 0
            ? "free hub key not configured"
            : null);
    if (verified.length === 0) {
      out.push(
        candidate(
          { host: "local", route: "hub", provider: p.id, harness: "freehand", model: `${p.id} (no verified model)` },
          gate ?? "hub lists no verified model",
        ),
      );
      continue;
    }
    for (const m of verified) {
      const combo = {
        host: "local" as const,
        route: "hub" as const,
        provider: p.id,
        harness: "freehand",
        model: hubModelId(p.hub, m.model),
      };
      out.push(candidate(combo, gateEligible(gate, combo)));
    }
  }
  for (const r of s.budget?.natives?.rows ?? []) {
    const supported = r.source === "opencode";
    const reason =
      base ??
      (!supported
        ? "unsupported route native/kilo (runner supports opencode only)"
        : r.state !== "ready"
          ? `native model ${r.state}`
          : r.probe_state === "unusable"
            ? "native probe unusable"
            : null);
    const combo = {
      host: "local" as const,
      route: "native" as const,
      provider: r.source,
      harness: r.source,
      model: r.model,
    };
    out.push(candidate(combo, gateEligible(reason, combo)));
  }
  for (const h of LOGIN_HARNESSES) {
    const state = sourceState.get(`login:${h}`);
    out.push(
      candidate(
        { host: "local", route: "native", provider: h, harness: h, model: `${h} login` },
        base ??
          `unsupported route native/${h} (runner supports opencode only)${state === "ready" ? "" : "; not signed in"}`,
      ),
    );
  }
  return out;
}
