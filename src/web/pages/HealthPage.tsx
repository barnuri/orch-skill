import type { DashboardHealthSummary, HealthState, ProviderQuotaHealth } from "../../shared/types/health";
import { describeFailure } from "../api/result";
import { ApiFailure, useDashboardHealth } from "../api/queries";
import { Chip } from "../components/Chip";
import { EmptyState } from "../components/EmptyState";
import { PageHead } from "../components/PageHead";
import { PanelBox } from "../components/Panel";
import { Skeleton } from "../components/Skeleton";
import "./health.css";
import "./pages.css";

function stateLabel(state: HealthState): string {
  return state === "ok" ? "healthy" : state;
}

function HealthChip({ state }: { state: HealthState }) {
  const status = state === "ok" ? "done" : state === "error" ? "error" : state === "degraded" ? "waiting" : "default";
  return <Chip status={status}>{stateLabel(state)}</Chip>;
}

function stale(seconds: number | null): boolean {
  return seconds !== null && seconds > 60;
}

function providerQuota(provider: ProviderQuotaHealth): string {
  const requests =
    provider.remaining_requests === null || provider.request_limit === null
      ? null
      : `${provider.remaining_requests}/${provider.request_limit} requests`;
  const tokens =
    provider.remaining_tokens === null || provider.token_limit === null
      ? null
      : `${provider.remaining_tokens}/${provider.token_limit} tokens`;
  return (
    [requests, tokens].filter((value): value is string => value !== null).join(" · ") || "No quota counters reported"
  );
}

function HealthContent({ health }: { health: DashboardHealthSummary }) {
  return (
    <div className="health-grid">
      <PanelBox className="health-section">
        <div className="health-section-head">
          <h2>Harnesses</h2>
          <span>{health.harnesses.length}</span>
        </div>
        {health.harnesses.length === 0 ? (
          <EmptyState title="No harnesses detected">Orch did not return any configured harnesses.</EmptyState>
        ) : (
          <div className="health-list">
            {health.harnesses.map((harness) => (
              <article className="health-row" key={harness.id}>
                <div>
                  <strong className="mono">{harness.id}</strong>
                  <p>{harness.message}</p>
                </div>
                <div className="health-row-status">
                  <HealthChip state={harness.status} />
                  <span className="muted">login: {harness.login.replace("_", " ")}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </PanelBox>

      <PanelBox className="health-section">
        <div className="health-section-head">
          <h2>llm-hub providers</h2>
          <span>{health.providers.length}</span>
        </div>
        {health.provider_message !== null ? (
          <div className="health-inline-warning">{health.provider_message}</div>
        ) : null}
        {health.providers.length === 0 && health.provider_message === null ? (
          <EmptyState title="No providers reported">The llm-hub health endpoint returned no providers.</EmptyState>
        ) : null}
        <div className="health-list">
          {health.providers.map((provider) => (
            <article className="health-row" key={provider.name}>
              <div>
                <strong>{provider.name}</strong>
                <p>{providerQuota(provider)}</p>
                {provider.message === "" ? null : <p>{provider.message}</p>}
              </div>
              <div className="health-row-status">
                <HealthChip state={provider.status} />
                {provider.reset_at === null ? null : (
                  <span className="muted">resets {new Date(provider.reset_at).toLocaleString()}</span>
                )}
              </div>
            </article>
          ))}
        </div>
      </PanelBox>

      <PanelBox className="health-section health-sources">
        <div className="health-section-head">
          <h2>External sources</h2>
          <span>{health.sources.length}</span>
        </div>
        {health.sources.length === 0 ? (
          <EmptyState title="No external sources">Register status sources through the health API.</EmptyState>
        ) : (
          <div className="health-list">
            {health.sources.map((source) => (
              <article className="health-row" key={source.id}>
                <div>
                  <strong>{source.name}</strong>
                  <p className="mono">{source.id}</p>
                  {source.message === "" ? null : <p>{source.message}</p>}
                </div>
                <div className="health-row-status">
                  <HealthChip state={source.status} />
                  {stale(source.age_seconds) ? <Chip status="waiting">stale</Chip> : null}
                  <span className="muted">
                    {source.checked_at === null
                      ? "not checked"
                      : `checked ${new Date(source.checked_at).toLocaleTimeString()}`}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </PanelBox>

      {health.warnings.length === 0 ? null : (
        <PanelBox className="health-section health-warnings">
          <div className="health-section-head">
            <h2>Warnings</h2>
            <span>{health.warnings.length}</span>
          </div>
          <ul>
            {health.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </PanelBox>
      )}
    </div>
  );
}

export function HealthPage() {
  const query = useDashboardHealth();
  const health = query.data;
  const failure =
    query.error instanceof ApiFailure
      ? describeFailure(query.error.result, "health request failed")
      : query.error === null
        ? null
        : "health request failed";
  const subtitle =
    health === undefined
      ? "Checking dashboard dependencies and external sources…"
      : `Last checked ${new Date(health.generated_at).toLocaleTimeString()} · Bun ${health.server.bun_version} · pid ${health.server.pid}`;

  return (
    <>
      <PageHead
        title="Health"
        subtitle={subtitle}
        toolbar={health === undefined ? null : <HealthChip state={health.overall} />}
      />
      {failure !== null && health === undefined ? <div className="notice">{failure}</div> : null}
      {health === undefined && failure === null ? <Skeleton rows={7} /> : null}
      {health === undefined ? null : <HealthContent health={health} />}
    </>
  );
}
