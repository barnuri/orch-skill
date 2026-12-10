import { useState } from "react";
import { Chip, EmptyState, PanelBox, QuotaCard, SecretField } from "../../components";
import { useDashboardHealth } from "../../api/queries";
import type { ProviderQuotaHealth } from "../../../shared/types/health";
import { SetupGate } from "./SetupGate";
import { SetupLayout } from "./SetupLayout";

function quotaReset(provider: ProviderQuotaHealth): string {
  if (provider.reset_at !== null) {
    return `resets ${new Date(provider.reset_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  }
  return provider.cooldown_until === null ? provider.message : `cooldown until ${provider.cooldown_until}`;
}

export function ModelsPage() {
  const query = useDashboardHealth();
  const [keys, setKeys] = useState<Record<string, string>>({});
  const providers = query.data?.providers ?? [];
  const state = query.isPending ? "loading" : query.isError ? "error" : providers.length === 0 ? "empty" : "ready";
  return (
    <SetupLayout screen="models" title="Models" subtitle="Read live llm-hub provider health and quota, then connect keys when the orch connector is configured.">
      <SetupGate state={state} label="providers" message={query.error instanceof Error ? query.error.message : query.data?.provider_message ?? "Configure llm-hub to list providers."} onRetry={() => void query.refetch()}>
        <div className="setup-model-grid">
          <PanelBox className="setup-provider-panel">
            <div className="setup-panel-head"><h2>Providers</h2><span>live health · key add unavailable</span></div>
            {providers.map((provider) => (
              <article className="setup-provider-row" key={provider.name}>
                <div className="setup-provider-head"><div><strong>{provider.name}</strong><span className="mono">{provider.message}</span></div><Chip status={provider.status === "ok" ? "done" : "waiting"}>{provider.status}</Chip></div>
                <SecretField id={`provider-${provider.name}`} label={`${provider.name} API key`} value={keys[provider.name] ?? ""} placeholder="Provider key add is not exposed by orch" testResult={{ status: "error", message: "Demo data: provider add and test require an orch hub connector." }} onChange={(value) => setKeys((current) => ({ ...current, [provider.name]: value }))} />
              </article>
            ))}
          </PanelBox>
          <aside className="setup-quota-grid" aria-label="Provider quota">
            {providers.filter((provider) => provider.request_limit !== null).map((provider) => <QuotaCard key={provider.name} label={provider.name} used={(provider.request_limit ?? 0) - (provider.remaining_requests ?? 0)} total={provider.request_limit ?? 0} unit="requests" resetLabel={quotaReset(provider)} />)}
            {providers.every((provider) => provider.request_limit === null) ? <EmptyState title="No request quotas reported">The configured providers do not expose request limits.</EmptyState> : null}
          </aside>
        </div>
      </SetupGate>
    </SetupLayout>
  );
}
