import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

import { HEALTH_STATES, type HarnessLoginState, type HealthState } from "../types/health";

const healthState = z.enum(HEALTH_STATES);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);
const httpUrl = z
  .url()
  .refine((value) => value.startsWith("http://") || value.startsWith("https://"), "URL must use http or https");
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

@ZodObject({ description: "A registered external health status source." })
export class StatusSourceDto extends ZodDto {
  @ZodField(id, { description: "Stable source id." }) id!: string;
  @ZodField(z.string().trim().min(1).max(200), { description: "Display name." }) name!: string;
  @ZodField(httpUrl, { description: "HTTP endpoint queried by the orch server." }) url!: string;
  @ZodField(z.number().int().min(100).max(30000), { description: "Probe timeout in milliseconds." })
  timeout_ms!: number;
  @ZodField(z.boolean(), { description: "False skips this source while keeping it registered." }) enabled!: boolean;
  @ZodField(z.record(z.string().min(1).max(100), envName), {
    description: "HTTP header names mapped to environment variable names.",
  })
  headers_from_env!: Record<string, string>;
}

export class StatusSourceInputDto extends ZodDto {
  static override schema = z
    .object({
      id,
      name: z.string().trim().min(1).max(200),
      url: httpUrl,
      timeout_ms: z.number().int().min(100).max(30000).optional(),
      enabled: z.boolean().optional(),
      headers_from_env: z.record(z.string().min(1).max(100), envName).optional(),
    })
    .strict();
}

export class StatusSourceUpdateDto extends ZodDto {
  static override schema = z
    .object({
      name: z.string().trim().min(1).max(200).optional(),
      url: httpUrl.optional(),
      timeout_ms: z.number().int().min(100).max(30000).optional(),
      enabled: z.boolean().optional(),
      headers_from_env: z.record(z.string().min(1).max(100), envName).optional(),
    })
    .strict();
}

@ZodObject({ description: "All registered external status sources." })
export class StatusSourcesEnvelopeDto extends ZodDto {
  @ZodField(z.array(StatusSourceDto.schema), { description: "Registered sources." }) items!: StatusSourceDto[];
}

@ZodObject({ description: "Latest probe result for an external status source." })
export class StatusSourceResultDto extends ZodDto {
  @ZodField(id, { description: "Registered source id." }) id!: string;
  @ZodField(z.string(), { description: "Display name." }) name!: string;
  @ZodField(healthState, { description: "Probe state." }) status!: HealthState;
  @ZodField(z.string().nullable(), { description: "Last successful check, in UTC." }) checked_at!: string | null;
  @ZodField(z.number().int().nonnegative().nullable(), { description: "Age in seconds." }) age_seconds!: number | null;
  @ZodField(z.string(), { description: "Safe status message." }) message!: string;
  @ZodField(z.record(z.string(), z.unknown()).optional(), { description: "Non-secret source metrics." })
  metrics?: Record<string, unknown>;
}

@ZodObject({ description: "Harness installation and login health." })
export class HarnessHealthDto extends ZodDto {
  @ZodField(z.string(), { description: "Harness id." }) id!: string;
  @ZodField(healthState, { description: "Aggregate harness state." }) status!: HealthState;
  @ZodField(z.boolean(), { description: "Harness binary or service is available." }) installed!: boolean;
  @ZodField(z.boolean(), { description: "Harness is enabled in orch settings." }) enabled!: boolean;
  @ZodField(z.boolean(), { description: "orch has an adapter for the harness." }) wired!: boolean;
  @ZodField(z.enum(["logged_in", "logged_out", "unknown"]), {
    description: "Login state when a reliable probe exists.",
  })
  login!: HarnessLoginState;
  @ZodField(z.string(), { description: "Readiness detail." }) message!: string;
}

@ZodObject({ description: "llm-hub provider quota health." })
export class ProviderQuotaHealthDto extends ZodDto {
  @ZodField(z.string(), { description: "Provider name." }) name!: string;
  @ZodField(healthState, { description: "Provider state." }) status!: HealthState;
  @ZodField(z.number().nonnegative().nullable(), { description: "Remaining requests." }) remaining_requests!:
    | number
    | null;
  @ZodField(z.number().nonnegative().nullable(), { description: "Configured request limit." }) request_limit!:
    | number
    | null;
  @ZodField(z.number().nonnegative().nullable(), { description: "Remaining tokens." }) remaining_tokens!: number | null;
  @ZodField(z.number().nonnegative().nullable(), { description: "Configured token limit." }) token_limit!:
    | number
    | null;
  @ZodField(z.string().nullable(), { description: "Cooldown end in UTC." }) cooldown_until!: string | null;
  @ZodField(z.string().nullable(), { description: "Quota reset in UTC." }) reset_at!: string | null;
  @ZodField(z.string(), { description: "Safe provider status detail." }) message!: string;
}

@ZodObject({ description: "Dashboard process health." })
export class ServerHealthSummaryDto extends ZodDto {
  @ZodField(healthState, { description: "Server state." }) status!: HealthState;
  @ZodField(z.string(), { description: "Server detail." }) message!: string;
  @ZodField(z.number().int(), { description: "Process id." }) pid!: number;
  @ZodField(z.string(), { description: "Bun version." }) bun_version!: string;
}

@ZodObject({ description: "Aggregate dashboard, harness, provider and external source health." })
export class DashboardHealthSummaryDto extends ZodDto {
  @ZodField(healthState, { description: "Overall state." }) overall!: HealthState;
  @ZodField(z.string(), { description: "Generation time in UTC." }) generated_at!: string;
  @ZodField(ServerHealthSummaryDto.schema, { description: "Dashboard process health." })
  server!: ServerHealthSummaryDto;
  @ZodField(z.array(HarnessHealthDto.schema), { description: "Harness readiness." }) harnesses!: HarnessHealthDto[];
  @ZodField(z.array(ProviderQuotaHealthDto.schema), { description: "llm-hub provider quotas." })
  providers!: ProviderQuotaHealthDto[];
  @ZodField(z.string().nullable(), { description: "Provider probe problem, if providers are unavailable." })
  provider_message!: string | null;
  @ZodField(z.array(StatusSourceResultDto.schema), { description: "External status-source results." })
  sources!: StatusSourceResultDto[];
  @ZodField(z.array(z.string()), { description: "Non-fatal aggregate warnings." }) warnings!: string[];
}
