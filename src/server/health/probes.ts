import { z } from "zod";

import type { ProviderQuotaHealth, StatusSourceRegistration, StatusSourceResult } from "../../shared/types/health";

const MAX_RESPONSE_BYTES = 256 * 1024;
const statusResult = z
  .object({
    status: z.enum(["ok", "degraded", "error"]),
    message: z.string().max(2000).optional(),
    metrics: z.record(z.string(), z.unknown()).optional(),
    updated_at: z.string().optional(),
  })
  .strict();
const providerShape = z
  .object({
    name: z.string().min(1).optional(),
    provider: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    status: z.string().optional(),
    available: z.boolean().optional(),
    remaining_requests: z.number().nonnegative().nullable().optional(),
    request_limit: z.number().nonnegative().nullable().optional(),
    remaining_tokens: z.number().nonnegative().nullable().optional(),
    token_limit: z.number().nonnegative().nullable().optional(),
    remaining: z.number().nonnegative().nullable().optional(),
    limit: z.number().nonnegative().nullable().optional(),
    cooldown_until: z.string().nullable().optional(),
    cooldown: z.string().nullable().optional(),
    reset_at: z.string().nullable().optional(),
    reset: z.string().nullable().optional(),
    message: z.string().max(2000).optional(),
  })
  .passthrough();
const providersShape = z.object({ providers: z.array(providerShape) });

export interface ProbeClock {
  now(): Date;
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

const defaultClock: ProbeClock = { now: () => new Date(), fetch: (input, init) => fetch(input, init) };

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return JSON.parse(await response.text());
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("response exceeds 256 KiB");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function ageSeconds(updatedAt: string | undefined, now: Date): number | null {
  if (updatedAt === undefined) {
    return null;
  }
  const time = Date.parse(updatedAt);
  return Number.isFinite(time) ? Math.max(0, Math.floor((now.getTime() - time) / 1000)) : null;
}

export async function probeStatusSource(
  source: StatusSourceRegistration,
  clock: ProbeClock = defaultClock,
  authorizationFallback = "",
): Promise<StatusSourceResult> {
  const now = clock.now();
  if (!source.enabled) {
    return {
      id: source.id,
      name: source.name,
      status: "unknown",
      checked_at: null,
      age_seconds: null,
      message: "disabled",
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), source.timeout_ms);
  try {
    const headers = new Headers();
    for (const [header, variable] of Object.entries(source.headers_from_env)) {
      const value = process.env[variable];
      if (value !== undefined && value !== "") {
        headers.set(header, value);
      }
    }
    if (!headers.has("Authorization") && authorizationFallback !== "") {
      headers.set("Authorization", authorizationFallback);
    }
    const response = await clock.fetch(source.url, { headers, signal: controller.signal, redirect: "error" });
    if (!response.ok) {
      return {
        id: source.id,
        name: source.name,
        status: "error",
        checked_at: now.toISOString(),
        age_seconds: 0,
        message: `health endpoint returned ${response.status}`,
      };
    }
    const parsed = statusResult.safeParse(await boundedJson(response));
    if (!parsed.success) {
      return {
        id: source.id,
        name: source.name,
        status: "error",
        checked_at: now.toISOString(),
        age_seconds: 0,
        message: "health endpoint returned an invalid status document",
      };
    }
    const checkedAt = parsed.data.updated_at ?? now.toISOString();
    return {
      id: source.id,
      name: source.name,
      status: parsed.data.status,
      checked_at: checkedAt,
      age_seconds: ageSeconds(checkedAt, now),
      message: parsed.data.message ?? "",
      ...(parsed.data.metrics === undefined ? {} : { metrics: parsed.data.metrics }),
    };
  } catch (err: unknown) {
    const message =
      err instanceof Error && err.name === "AbortError"
        ? "health endpoint timed out"
        : "health endpoint could not be reached";
    return {
      id: source.id,
      name: source.name,
      status: "error",
      checked_at: now.toISOString(),
      age_seconds: 0,
      message,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface ProviderProbeResult {
  providers: ProviderQuotaHealth[];
  message: string | null;
}

function providerState(provider: z.infer<typeof providerShape>): ProviderQuotaHealth["status"] {
  if (provider.available === false || provider.status === "error" || provider.status === "unavailable") {
    return "error";
  }
  if (
    provider.status === "degraded" ||
    (provider.cooldown_until !== undefined && provider.cooldown_until !== null) ||
    (provider.cooldown !== undefined && provider.cooldown !== null)
  ) {
    return "degraded";
  }
  return "ok";
}

const profilesShape = z.object({
  profiles: z.array(
    z.object({
      name: z.string().min(1),
      enabled: z.boolean().optional(),
      healthy: z.boolean().nullable().optional(),
    }),
  ),
});

// llm-hub lists only preset providers in /api/providers/health. A hub built from plain profiles
// (copilot, local, llm gateways) reports none, so the profile list stands in for them.
async function profileFallback(
  url: string,
  headers: Headers,
  signal: AbortSignal,
  clock: ProbeClock,
): Promise<ProviderProbeResult> {
  const response = await clock.fetch(`${url.replace(/\/$/, "")}/api/profiles`, { headers, signal, redirect: "error" });
  if (!response.ok) {
    return { providers: [], message: null };
  }
  const parsed = profilesShape.safeParse(await boundedJson(response));
  if (!parsed.success) {
    return { providers: [], message: null };
  }
  return {
    providers: parsed.data.profiles
      .filter((profile) => profile.enabled !== false)
      .map((profile) => ({
        name: profile.name,
        status: profile.healthy === false ? "error" : "ok",
        remaining_requests: null,
        request_limit: null,
        remaining_tokens: null,
        token_limit: null,
        cooldown_until: null,
        reset_at: null,
        message: "",
      })),
    message: null,
  };
}

export async function probeLlmHubProviders(
  url: string | undefined,
  apiKey: string | undefined,
  clock: ProbeClock = defaultClock,
): Promise<ProviderProbeResult> {
  if (url === undefined || url.trim() === "") {
    return { providers: [], message: "llm-hub is not configured" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const headers = new Headers();
    if (apiKey !== undefined && apiKey !== "") {
      headers.set("Authorization", `Bearer ${apiKey}`);
    }
    const response = await clock.fetch(`${url.replace(/\/$/, "")}/api/providers/health`, {
      headers,
      signal: controller.signal,
      redirect: "error",
    });
    if (!response.ok) {
      return { providers: [], message: `llm-hub returned ${response.status}` };
    }
    const parsed = providersShape.safeParse(await boundedJson(response));
    if (!parsed.success) {
      return { providers: [], message: "llm-hub returned an invalid provider health document" };
    }
    if (parsed.data.providers.length === 0) {
      return profileFallback(url, headers, controller.signal, clock);
    }
    return {
      providers: parsed.data.providers.map((provider, index) => ({
        name: provider.name ?? provider.provider ?? provider.id ?? `provider-${index + 1}`,
        status: providerState(provider),
        remaining_requests: provider.remaining_requests ?? provider.remaining ?? null,
        request_limit: provider.request_limit ?? provider.limit ?? null,
        remaining_tokens: provider.remaining_tokens ?? null,
        token_limit: provider.token_limit ?? null,
        cooldown_until: provider.cooldown_until ?? provider.cooldown ?? null,
        reset_at: provider.reset_at ?? provider.reset ?? null,
        message: provider.message ?? "",
      })),
      message: null,
    };
  } catch (err: unknown) {
    return {
      providers: [],
      message:
        err instanceof Error && err.name === "AbortError"
          ? "llm-hub health probe timed out"
          : "llm-hub health probe could not be reached",
    };
  } finally {
    clearTimeout(timer);
  }
}
