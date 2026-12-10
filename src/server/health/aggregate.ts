import type { DashboardHealthSummary, HarnessHealth, HealthState, StatusSourceResult } from "../../shared/types/health";
import type { HarnessesEnvelope } from "../../shared/types/harness-status";
import { hubAdmin } from "../chats/hub-selection";
import { listHarnessesHandler } from "../routes/harnesses-routes";
import type { ServerContext } from "../types/server-context";
import { probeLlmHubProviders, probeStatusSource, type ProviderProbeResult } from "./probes";
import { StatusSourceRegistry } from "./status-sources";

export interface HealthDependencies {
  harnesses?: (ctx: ServerContext) => Promise<HarnessesEnvelope | null>;
  providers?: (url: string | undefined, apiKey: string | undefined) => Promise<ProviderProbeResult>;
  source?: typeof probeStatusSource;
}

function stateWeight(state: HealthState): number {
  return { ok: 0, unknown: 1, degraded: 2, error: 3 }[state];
}

function highest(states: HealthState[]): HealthState {
  return states.reduce<HealthState>((current, state) => stateWeight(state) > stateWeight(current) ? state : current, "ok");
}

function harnessHealth(envelope: HarnessesEnvelope): HarnessHealth[] {
  return envelope.harnesses.map((harness) => {
    if (!harness.enabled) {
      return { id: harness.id, status: "unknown", installed: harness.available, enabled: false, wired: harness.wired, login: "unknown", message: "disabled in settings" };
    }
    if (!harness.available || !harness.wired) {
      return { id: harness.id, status: "degraded", installed: harness.available, enabled: true, wired: harness.wired, login: "unknown", message: harness.reason || "harness is unavailable" };
    }
    return { id: harness.id, status: "ok", installed: true, enabled: true, wired: true, login: "unknown", message: "installed; login state is unknown" };
  });
}

async function readHarnesses(ctx: ServerContext): Promise<HarnessesEnvelope | null> {
  const response = await listHarnessesHandler(ctx)(new Request("http://orch.local/api/harnesses"), {});
  if (!response.ok) {
    return null;
  }
  return response.json() as Promise<HarnessesEnvelope>;
}

export async function aggregateHealth(ctx: ServerContext, dependencies: HealthDependencies = {}): Promise<DashboardHealthSummary> {
  const registry = new StatusSourceRegistry(ctx.paths.home);
  const admin = hubAdmin(ctx.paths.home);
  const [harnessEnvelope, providerResult, sources] = await Promise.all([
    (dependencies.harnesses ?? readHarnesses)(ctx),
    (dependencies.providers ?? probeLlmHubProviders)(admin?.base, admin?.apiKey),
    Promise.all(registry.list().map((source) => (dependencies.source ?? probeStatusSource)(source))),
  ]);
  const harnesses = harnessEnvelope === null ? [] : harnessHealth(harnessEnvelope);
  const warnings: string[] = [];
  if (harnessEnvelope === null) {
    warnings.push("Harness detection did not complete.");
  }
  if (providerResult.message !== null) {
    warnings.push(providerResult.message);
  }
  const unavailableHarnesses = harnesses.filter((harness) => harness.enabled && harness.status !== "ok").length;
  const providerStates = providerResult.providers.map((provider) => provider.status);
  const sourceStates = sources.map((source) => source.status).filter((state) => state !== "unknown");
  const overall = highest([
    harnessEnvelope === null ? "degraded" : "ok",
    unavailableHarnesses > 0 ? "degraded" : "ok",
    providerResult.message === null ? highest(providerStates.length === 0 ? ["ok"] : providerStates) : "unknown",
    highest(sourceStates.length === 0 ? ["ok"] : sourceStates),
  ]);
  return {
    overall,
    generated_at: new Date().toISOString(),
    server: { status: "ok", message: "dashboard server is responding", pid: process.pid, bun_version: Bun.version },
    harnesses,
    providers: providerResult.providers,
    provider_message: providerResult.message,
    sources: sources as StatusSourceResult[],
    warnings,
  };
}
