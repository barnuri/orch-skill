import { Button, Chip, KpiTile, PanelBox } from "../../components";
import { useSandboxVisible } from "../../api/queries";
import { InstallCard } from "./InstallCard";
import { clusterRowState, dispatcherMetrics, useDispatcherStatus } from "./dispatcher-status";
import { SANDBOX_ITEMS, nextSandboxItem, type SandboxItem } from "./sandbox-data";
import { useSandboxInstalled } from "./sandbox-installed";
import { SandboxLayout } from "./SandboxLayout";
import { SandboxTabs } from "./SandboxTabs";
import { SharedFoldersCard } from "./SharedFoldersCard";

export function SandboxOverview() {
  const dispatcher = useDispatcherStatus();
  const { install } = useSandboxVisible();
  const installed = useSandboxInstalled().state === "installed";
  const cluster = clusterRowState(dispatcher);
  // Only the cluster row is live. The other rows are still demo data and carry the "Demo data" label.
  const items: readonly SandboxItem[] = SANDBOX_ITEMS.map((item) =>
    item.id === "cluster" ? { ...item, ...cluster } : item,
  );
  const complete = items.filter((item) => item.state === "done").length;
  const next = nextSandboxItem(items);
  return (
    <SandboxLayout
      screen="overview"
      title="Sandbox"
      demoData
      subtitle="Build a trusted route from issue intake to a reviewed pull request."
      toolbar={
        <>
          {installed ? <SandboxTabs current="overview" /> : null}
          <Chip status="waiting">
            {complete} of {items.length} ready
          </Chip>
        </>
      }
    >
      {install ? <InstallCard /> : null}
      <section className="sandbox-overview-lead">
        <div>
          <span className="sandbox-kicker">Live sandbox plan</span>
          <h2>{complete === items.length ? "Agent sandbox is ready" : "Finish the open checks, then launch"}</h2>
          <p>Orch re-checks each step as the system changes. Fixes save on the screen where you make them.</p>
        </div>
        <Button
          variant="primary"
          onClick={() => {
            location.hash = next.href.slice(1);
          }}
        >
          Continue sandbox
        </Button>
      </section>
      <section className="sandbox-kpis" aria-label="Sandbox progress">
        <KpiTile label="Ready" value={`${complete}/${items.length}`} meta="checks passing" tone="ok" />
        <KpiTile label="Open" value={String(items.length - complete)} meta="need attention" tone="neutral" />
        <KpiTile label="Next" value={next.label} meta={next.detail} tone="acc" />
      </section>
      <PanelBox className="sandbox-check-list">
        <div className="sandbox-panel-head">
          <h2>Dispatcher status</h2>
          <span>{dispatcher.message}</span>
        </div>
        <div className="sandbox-kpis">
          {dispatcherMetrics(dispatcher)
            .slice(0, 5)
            .map((metric) => (
              <KpiTile
                key={metric.label}
                label={metric.label}
                value={metric.value}
                meta="dispatcher status"
                tone="neutral"
              />
            ))}
        </div>
      </PanelBox>
      <SharedFoldersCard />
      <PanelBox className="sandbox-check-list">
        <div className="sandbox-panel-head">
          <h2>Readiness checklist</h2>
          <span>updates automatically</span>
        </div>
        {items.map((item) => (
          <a className={`sandbox-check-row is-${item.state}`} href={item.href} key={item.id}>
            <span className="sandbox-check-icon" aria-hidden="true">
              {item.state === "done" ? "✓" : item.state === "blocked" ? "!" : "•"}
            </span>
            <span>
              <strong>{item.label}</strong>
              <small>{item.detail}</small>
            </span>
            <Chip
              status={
                item.state === "done"
                  ? "done"
                  : item.state === "blocked"
                    ? "error"
                    : item.state === "attention"
                      ? "waiting"
                      : "default"
              }
            >
              {item.state === "attention"
                ? "needs attention"
                : item.state === "blocked"
                  ? "blocked"
                  : item.state === "done"
                    ? "ready"
                    : "not started"}
            </Chip>
          </a>
        ))}
      </PanelBox>
    </SandboxLayout>
  );
}
