import { Button, Chip, KpiTile, PanelBox } from "../../components";
import { SETUP_ITEMS, nextSetupItem } from "./setup-data";
import { SetupLayout } from "./SetupLayout";

export function SetupOverview() {
  const complete = SETUP_ITEMS.filter((item) => item.state === "done").length;
  const next = nextSetupItem();
  return (
    <SetupLayout screen="overview" title="Setup" demoData subtitle="Build a trusted route from issue intake to a reviewed pull request." toolbar={<Chip status="waiting">{complete} of {SETUP_ITEMS.length} ready</Chip>}>
      <section className="setup-overview-lead">
        <div>
          <span className="setup-kicker">Live setup plan</span>
          <h2>{complete === SETUP_ITEMS.length ? "Agent sandbox is ready" : "Finish the open checks, then launch"}</h2>
          <p>Orch re-checks each step as the system changes. Fixes save on the screen where you make them.</p>
        </div>
        <Button variant="primary" onClick={() => { location.hash = next.href.slice(1); }}>Continue setup</Button>
      </section>
      <section className="setup-kpis" aria-label="Setup progress">
        <KpiTile label="Ready" value={`${complete}/${SETUP_ITEMS.length}`} meta="checks passing" tone="ok" />
        <KpiTile label="Open" value={String(SETUP_ITEMS.length - complete)} meta="need attention" tone="neutral" />
        <KpiTile label="Next" value={next.label} meta={next.detail} tone="acc" />
      </section>
      <PanelBox className="setup-check-list">
        <div className="setup-panel-head"><h2>Readiness checklist</h2><span>updates automatically</span></div>
        {SETUP_ITEMS.map((item) => (
          <a className={`setup-check-row is-${item.state}`} href={item.href} key={item.id}>
            <span className="setup-check-icon" aria-hidden="true">{item.state === "done" ? "✓" : item.state === "blocked" ? "!" : "•"}</span>
            <span><strong>{item.label}</strong><small>{item.detail}</small></span>
            <Chip status={item.state === "done" ? "done" : item.state === "blocked" ? "error" : item.state === "attention" ? "waiting" : "default"}>{item.state === "attention" ? "needs attention" : item.state === "blocked" ? "blocked" : item.state === "done" ? "ready" : "not started"}</Chip>
          </a>
        ))}
      </PanelBox>
    </SetupLayout>
  );
}
