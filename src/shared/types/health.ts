export const HEALTH_STATES = ["ok", "degraded", "error", "unknown"] as const;
export type HealthState = (typeof HEALTH_STATES)[number];
export type HarnessLoginState = "logged_in" | "logged_out" | "unknown";

export interface StatusSourceRegistration {
  id: string;
  name: string;
  url: string;
  timeout_ms: number;
  enabled: boolean;
  headers_from_env: Record<string, string>;
}

export interface StatusSourceInput {
  id: string;
  name: string;
  url: string;
  timeout_ms?: number;
  enabled?: boolean;
  headers_from_env?: Record<string, string>;
}

export interface StatusSourceResult {
  id: string;
  name: string;
  status: HealthState;
  checked_at: string | null;
  age_seconds: number | null;
  message: string;
  metrics?: Record<string, unknown>;
}

export interface HarnessHealth {
  id: string;
  status: HealthState;
  installed: boolean;
  enabled: boolean;
  wired: boolean;
  login: HarnessLoginState;
  message: string;
}

export interface ProviderQuotaHealth {
  name: string;
  status: HealthState;
  remaining_requests: number | null;
  request_limit: number | null;
  remaining_tokens: number | null;
  token_limit: number | null;
  cooldown_until: string | null;
  reset_at: string | null;
  message: string;
}

export interface ServerHealthSummary {
  status: HealthState;
  message: string;
  pid: number;
  bun_version: string;
}

export interface DashboardHealthSummary {
  overall: HealthState;
  generated_at: string;
  server: ServerHealthSummary;
  harnesses: HarnessHealth[];
  providers: ProviderQuotaHealth[];
  provider_message: string | null;
  sources: StatusSourceResult[];
  warnings: string[];
}

export interface StatusSourcesEnvelope {
  items: StatusSourceRegistration[];
}
