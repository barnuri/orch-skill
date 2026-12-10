import { useState } from "react";
import { Chip, PanelBox, QuotaCard, SecretField } from "../../components";
import type { SecretTestStatus } from "../../components/SecretField";
import { useToast } from "../../components/Toast";
import { SetupLayout } from "./SetupLayout";

const PROVIDERS = [
  { id: "openrouter", name: "OpenRouter Free", policy: "may-train", models: 12, used: 1842, total: 5000, unit: "requests", reset: "resets 12:00" },
  { id: "cerebras", name: "Cerebras", policy: "may-train", models: 5, used: 116, total: 2000, unit: "requests", reset: "resets 14:00" },
  { id: "mistral", name: "Mistral", policy: "may-train", models: 4, used: 37, total: 500, unit: "requests", reset: "resets 09:00" },
  { id: "kilo", name: "Kilo Cloud", policy: "may-train", models: 8, used: 62, total: 100, unit: "requests", reset: "resets 16:30" },
] as const;

export function ModelsPage() {
  const toast = useToast();
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, { status: SecretTestStatus; message?: string }>>({});
  const test = (id: string): void => {
    const provider = PROVIDERS.find((item) => item.id === id);
    setResults((current) => ({ ...current, [id]: { status: "testing", message: "Testing connection…" } }));
    window.setTimeout(() => {
      setResults((current) => ({ ...current, [id]: { status: "ok", message: `Connected in 184 ms · ${provider?.models ?? 0} models` } }));
      toast("ok", `${provider?.name ?? "Provider"} key works`);
    }, 500);
  };
  return (
    <SetupLayout screen="models" title="Models" subtitle="Connect free model sources and watch the quota that determines routing.">
      <div className="setup-model-grid">
        <PanelBox className="setup-provider-panel">
          <div className="setup-panel-head"><h2>Providers</h2><span>keys stay outside orch state</span></div>
          {PROVIDERS.map((provider) => (
            <article className="setup-provider-row" key={provider.id}>
              <div className="setup-provider-head"><div><strong>{provider.name}</strong><span className="mono">{provider.models} coding models</span></div><div><Chip status="done">connected</Chip><Chip status="may-train">{provider.policy}</Chip></div></div>
              <SecretField id={`provider-${provider.id}`} label={`${provider.name} API key`} value={keys[provider.id] ?? "sk_live_••••••••"} placeholder="Paste provider key" testResult={results[provider.id]} onChange={(value) => setKeys((current) => ({ ...current, [provider.id]: value }))} onTest={() => test(provider.id)} />
            </article>
          ))}
        </PanelBox>
        <aside className="setup-quota-grid" aria-label="Provider quota">
          {PROVIDERS.map((provider) => <QuotaCard key={provider.id} label={provider.name} used={provider.used} total={provider.total} unit={provider.unit} resetLabel={provider.reset} />)}
        </aside>
      </div>
    </SetupLayout>
  );
}
