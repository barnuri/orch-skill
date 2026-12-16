import type { RetroData } from "../../../skills/orch/core/runs/retro";
import { useRunRetro } from "./queries";

const dur = (s: number): string => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : s >= 60 ? `${Math.round(s / 60)}m` : `${s}s`);
const pct = (v: number | null): string => (v === null ? "n/a" : `${Math.round(v * 100)}%`);

function Facts({ d }: { d: RetroData }) {
  const w = d.waste;
  const rows: [string, string][] = [
    ["Wall time", `${dur(d.timeline.wall_secs)} (paused ${dur(d.timeline.paused_secs)})`],
    ["Idle", `${dur(d.idle.total_secs)} (${d.idle.pct_of_wall}%)`],
    ["Time to first node", d.timeline.first_node_secs === null ? "none started" : dur(d.timeline.first_node_secs)],
    ["Critical path", `${dur(d.timeline.critical_path.secs)}: ${d.timeline.critical_path.nodes.join(" > ") || "none"}`],
    ["Died in under 60 s", String(w.quick_deaths.length)],
    ["Retried nodes", String(w.retried.length)],
    ["Covered gap nodes", String(w.covered_gap_nodes.length)],
    ["Verifier refusals", `${w.verifier_refusals.length} (${w.verifier_refusals.filter((x) => x.same_profile).length} same profile)`],
    ["Waits", `rollout ${dur(w.wait_secs.rollout)}, quota ${dur(w.wait_secs.quota)}, input ${dur(w.wait_secs.input)}, load ${dur(w.wait_secs.load_throttle)}`],
    ["First-attempt pass rate", pct(d.quality.first_pass_rate)],
    ["Rework rate", pct(d.quality.rework_rate)],
    ["Cost", d.cost.total_usd === null ? "unknown" : `$${d.cost.total_usd.toFixed(2)}`],
  ];
  return (
    <dl className="retro-facts">
      {rows.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

/** The run page's Retro tab: the deterministic retro (findings first), idle intervals, and the writer's next-run section. */
export function RunRetro({ runId, live }: { runId: string; live: boolean }) {
  const q = useRunRetro(runId, true, live);
  if (q.isPending) return <div className="retro-panel" role="status">Building the retro…</div>;
  if (q.isError || !q.data) return <div className="retro-panel retro-error" role="alert">The retro could not be built.</div>;
  const d = q.data.retro;
  const idle = [...d.idle.intervals].sort((a, b) => b.secs - a.secs).slice(0, 10);
  return (
    <section className="retro-panel" aria-label="Run retro">
      <h2>Retro</h2>
      <Facts d={d} />
      <h3>Findings</h3>
      {d.findings.length === 0 ? <p>No rule fired.</p> : (
        <ul className="retro-findings">
          {d.findings.map((f) => (
            <li key={f.code}>
              <strong>{f.code}</strong> {f.rule} <span className="retro-value">({f.value}{f.detail ? `, ${f.detail}` : ""})</span>
              <div className="retro-fix">Fix: {f.fix}</div>
              {f.evidence.nodes.length ? <div className="retro-ev">Nodes: {f.evidence.nodes.join(", ")}</div> : null}
              {f.evidence.event_lines.length ? <div className="retro-ev">events.jsonl lines: {f.evidence.event_lines.join(", ")}</div> : null}
            </li>
          ))}
        </ul>
      )}
      <h3>Longest idle intervals</h3>
      {idle.length === 0 ? <p>No idle interval of 2 minutes or more.</p> : (
        <table className="retro-idle">
          <thead><tr><th>From</th><th>To</th><th>Length</th><th>Cause</th></tr></thead>
          <tbody>
            {idle.map((x) => (
              <tr key={x.from}><td>{x.from}</td><td>{x.to}</td><td>{dur(x.secs)}</td><td>{x.cause}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>What to change next run</h3>
      {q.data.next ? <pre className="retro-next">{q.data.next}</pre> : <p>Not written yet: the retro-writer job adds it after the run is done.</p>}
    </section>
  );
}
