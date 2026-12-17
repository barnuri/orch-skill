import { useState } from "react";
import type { StatsRow } from "./stats-view";
import { Button, EmptyState, PageHead, Segmented } from "../../components";
import { rel } from "../../lib/format";
import { denyCandidates, failureTotal, fmtMs, fmtRate, KINDS, leaderboard, MIN_TASKS, RANGES, sortRows, type Sort, type SortKey } from "./stats-view";
import { useStats } from "./use-stats";
import "./stats.css";

const COLUMNS: ReadonlyArray<{ key: SortKey; label: string }> = [
  { key: "key", label: "Name" }, { key: "tasks", label: "Tasks" }, { key: "successRate", label: "Success" },
  { key: "median", label: "Median" }, { key: "p90", label: "p90" }, { key: "failures", label: "Failures" }, { key: "lastUsed", label: "Last used" },
];

function failureText(row: StatsRow): string {
  const parts = Object.entries(row.failures).filter(([, n]) => n > 0).map(([name, n]) => `${name.replace("_", " ")} ${n}`);
  return parts.length === 0 ? "none" : parts.join(", ");
}

function RateBar({ row }: { row: StatsRow }) {
  const pct = row.successRate === null ? 0 : Math.round(row.successRate * 100);
  return (
    <span className="stats-bar" role="img" aria-label={`success rate ${fmtRate(row.successRate)}`}>
      <span className="stats-bar-fill" style={{ width: `${pct}%` }} />
    </span>
  );
}

export function StatsTable({ title, rows, cost = false }: { title: string; rows: readonly StatsRow[]; cost?: boolean }) {
  const [sort, setSort] = useState<Sort>({ key: "tasks", desc: true });
  const click = (key: SortKey): void => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "key" }));
  const sorted = sortRows(rows, sort);
  return (
    <section className="stats-block" aria-label={title}>
      <h2>{title}</h2>
      {rows.length === 0 ? <EmptyState title="No data">No tasks in this range.</EmptyState> : (
        <div className="stats-table-wrap">
          <table className="stats-table">
            <thead>
              <tr>
                {COLUMNS.map((c) => (
                  <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"}>
                    <Button className="stats-sort" onClick={() => click(c.key)}>{c.label}{sort.key === c.key ? (sort.desc ? " ▼" : " ▲") : ""}</Button>
                  </th>
                ))}
                {cost ? <th scope="col">Tokens / cost</th> : null}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.key}>
                  <th scope="row" className="stats-name">{r.key}</th>
                  <td>{r.tasks}<span className="stats-sub"> / {r.attempts} attempts</span></td>
                  <td><RateBar row={r} /> {fmtRate(r.successRate)}<span className="stats-sub"> PR {r.prOpened}, merged {r.merged}</span></td>
                  <td>{fmtMs(r.attemptMs.median)}<span className="stats-sub"> ok {fmtMs(r.successMs.median)}, to PR {fmtMs(r.timeToPrMs.median)}</span></td>
                  <td>{fmtMs(r.attemptMs.p90)}</td>
                  <td className={failureTotal(r) > 0 ? "stats-fail" : ""}>{failureText(r)}</td>
                  <td>{r.lastUsed === null ? "—" : rel(r.lastUsed)}</td>
                  {cost ? <td>{r.tokensIn + r.tokensOut > 0 ? `${r.tokensIn + r.tokensOut} tok` : "—"}{r.costUsd ? ` $${r.costUsd.toFixed(2)}` : ""}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function StatsPage() {
  const [range, setRange] = useState("7d");
  const [kind, setKind] = useState("all");
  const { data, loading, failed } = useStats(range, kind);
  const top = data === null ? [] : leaderboard(data.models);
  const deny = data === null ? [] : denyCandidates(data.models);
  return (
    <div className="stats-page">
      <PageHead title="Stats" subtitle="How each model and harness performed, from the dispatcher's task store." />
      <div className="stats-filters">
        <Segmented label="Time range" value={range} options={RANGES} onChange={setRange} />
        <Segmented label="Kind" value={kind} options={KINDS} onChange={setKind} />
      </div>
      {loading && data === null ? <p>Loading…</p> : null}
      {failed ? <p className="notice warn" role="status">The dispatcher does not answer or has no stats route yet.</p> : null}
      {data === null ? null : (
        <>
          <p className="stats-totals">{data.totals.tasks} tasks, {data.totals.attempts} attempts, {data.totals.succeeded} succeeded.</p>
          <section className="stats-block" aria-label="Top performers">
            <h2>Top performers</h2>
            <p className="stats-sub">Models with at least {MIN_TASKS} tasks, ranked by success rate, then median time of a successful task.</p>
            {top.length === 0 ? <EmptyState title="No ranked model yet">A model needs {MIN_TASKS} tasks and one success.</EmptyState> : (
              <ol className="stats-top">
                {top.map((r) => (
                  <li key={r.key}><strong>{r.key}</strong> <RateBar row={r} /> {fmtRate(r.successRate)} <span className="stats-sub">{r.tasks} tasks, median {fmtMs(r.successMs.median)}</span></li>
                ))}
              </ol>
            )}
            {deny.length === 0 ? null : <p className="stats-sub">Deny-list candidates (under 20% success): {deny.map((r) => r.key).join(", ")}.</p>}
          </section>
          <StatsTable title="Models" rows={data.models} />
          <StatsTable title="Harnesses" rows={data.harnesses} />
          <StatsTable title="Sources" rows={data.sources} />
          <section className="stats-block" aria-label="Matrix tasks">
            <h2>Matrix tasks</h2>
            {data.matrix.length === 0 ? <EmptyState title="No matrix task">No matrix task in this range.</EmptyState> : (
              <ul className="stats-matrix">
                {data.matrix.map((m) => (
                  <li key={m.parentId}><span className="mono">{m.parentId.slice(0, 8)}</span> first: <strong>{m.first ?? "—"}</strong>, best: <strong>{m.best ?? "—"}</strong> <span className="stats-sub">{m.children.length} sources</span></li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
