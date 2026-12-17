import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { OrchStats } from "../../../shared/dto/orch-stats";
import { api } from "../../api/client";
import { useSelectedHost } from "../../api/host-store";
import { EmptyState, PageHead, Segmented } from "../../components";
import { fmtMs, fmtRate, leaderboard, MIN_TASKS, RANGES, sinceOf } from "../sandbox/stats-view";
import { StatsTable } from "../sandbox/StatsPage";
import "../sandbox/stats.css";

const REFRESH_MS = 30_000;

function useOrchStats(range: string): { data: OrchStats | null; loading: boolean; failed: boolean } {
  const host = useSelectedHost();
  const q = useQuery({
    queryKey: ["orch-stats", host.id, range], staleTime: REFRESH_MS, refetchInterval: REFRESH_MS, retry: false,
    queryFn: async (): Promise<OrchStats | null> => {
      const r = await api.getOrchStats(sinceOf(range, Date.now()));
      return r.kind === "ok" ? r.body : null;
    },
  });
  return { data: q.data ?? null, loading: q.isPending, failed: q.isSuccess && q.data === null };
}

export function OrchStatsPage() {
  const [range, setRange] = useState("7d");
  const { data, loading, failed } = useOrchStats(range);
  const top = data === null ? [] : leaderboard(data.models);
  return (
    <div className="stats-page">
      <PageHead title="Stats" subtitle="How each model, harness and node kind performed in orch runs." />
      <div className="stats-filters"><Segmented label="Time range" value={range} options={RANGES} onChange={setRange} /></div>
      {loading && data === null ? <p>Loading…</p> : null}
      {failed ? <p className="notice warn" role="status">The server returned no stats.</p> : null}
      {data === null ? null : (
        <>
          <p className="stats-totals">{data.totals.nodes} nodes, {data.totals.succeeded} done, {data.totals.failed} failed.</p>
          <section className="stats-block" aria-label="Top performers">
            <h2>Top performers</h2>
            <p className="stats-sub">Models with at least {MIN_TASKS} nodes, ranked by success rate, then median time of a successful node.</p>
            {top.length === 0 ? <EmptyState title="No ranked model yet">A model needs {MIN_TASKS} nodes and one success.</EmptyState> : (
              <ol className="stats-top">
                {top.map((r) => <li key={r.key}><strong>{r.key}</strong> {fmtRate(r.successRate)} <span className="stats-sub">{r.tasks} nodes, median {fmtMs(r.successMs.median)}</span></li>)}
              </ol>
            )}
          </section>
          <StatsTable title="Models" rows={data.models} cost />
          <StatsTable title="Harnesses and profiles" rows={data.harnesses} cost />
          <StatsTable title="Node kinds" rows={data.kinds} cost />
        </>
      )}
    </div>
  );
}
