import type { RunFindingsSummary } from "./schemas";
import { useRunFindings } from "./queries";

/** Pure view of a findings summary: total, labels and the top codes. */
export function HealthTileView({ summary, label }: { summary: RunFindingsSummary; label: string }) {
  const { caught, missed, false_positive: fp, unlabelled } = summary.labels;
  return (
    <section className="health-tile" aria-label={label}>
      <h4>{label}</h4>
      <p className="health-total">{summary.total === 0 ? "No findings" : `${summary.total} findings`}</p>
      <dl className="health-labels">
        <div><dt>caught</dt><dd>{caught}</dd></div>
        <div><dt>missed</dt><dd>{missed}</dd></div>
        <div><dt>false positive</dt><dd>{fp}</dd></div>
        <div><dt>unlabelled</dt><dd>{unlabelled}</dd></div>
      </dl>
      {summary.by_code.length ? (
        <ul className="health-codes">
          {summary.by_code.slice(0, 5).map((c) => <li key={c.code}><code>{c.code}</code> {c.count}</li>)}
        </ul>
      ) : null}
    </section>
  );
}

/** Run-level health tile: counts from `GET /api/runs/{id}/findings`. */
export function RunHealthTile({ runId, live }: { runId: string; live: boolean }) {
  const q = useRunFindings(runId, live);
  if (q.isPending) return <section className="health-tile" role="status">Loading findings…</section>;
  if (q.isError || !q.data) return <section className="health-tile health-error" role="alert">Findings could not be loaded.</section>;
  return <HealthTileView summary={q.data} label="Run health" />;
}

/** Summarises the findings that name one node in their evidence. Pure, so the node tile needs no second request. */
export function nodeFindingsSummary(run: string, node: string, findings: { code: string; label?: string; evidence: string[] }[]): RunFindingsSummary {
  const mine = findings.filter((f) => f.evidence.includes(node));
  const counts = new Map<string, number>();
  const labels: RunFindingsSummary["labels"] = { caught: 0, missed: 0, false_positive: 0, unlabelled: 0 };
  for (const f of mine) {
    counts.set(f.code, (counts.get(f.code) ?? 0) + 1);
    const l = f.label;
    labels[l === "caught" || l === "missed" || l === "false_positive" ? l : "unlabelled"]++;
  }
  const by_code = [...counts].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return { run, total: mine.length, by_code, labels };
}

/** Node-level health tile: the findings whose evidence names this node, from the run's findings summary request. */
export function NodeHealthTile({ runId, node }: { runId: string; node: string }) {
  const q = useRunFindings(runId, false, node);
  if (q.isPending) return null;
  if (q.isError || !q.data) return null;
  return <HealthTileView summary={q.data} label={`Node ${node} health`} />;
}
