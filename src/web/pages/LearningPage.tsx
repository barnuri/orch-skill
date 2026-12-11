import "./learning.css";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { Lesson } from "../../../skills/orch/core/lessons";
import type { LearningArchiveEntryDto } from "../../shared/dto/learning-archive";
import type { MemoryEntry } from "../../shared/types/memory-entry";
import type { RunOverview } from "../../shared/types/run-overview";
import { api } from "../api/client";
import { ApiFailure, queryClient, useDocument } from "../api/queries";
import { useRuns } from "../runs/queries";
import { Button } from "../components/Button";
import { Chip } from "../components/Chip";
import { useConfirm } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { KpiTile } from "../components/KpiTile";
import { PageHead } from "../components/PageHead";
import { PanelBox } from "../components/Panel";
import { Segmented } from "../components/Segmented";
import { useToast } from "../components/Toast";
import { asMemoryDocument } from "../lib/documents";
import { formatWeekRange, leaderboard, totalRate, weeklyOutcomes } from "../lib/learning-logic";
import type { LeaderboardRow, PolicyFilter, WeeklyOutcome } from "../lib/learning-logic";
import { runOverviewSchema } from "../runs/schemas";
import { apiBase } from "../api/hosts";
import type { ApiResult } from "../api/result";

const POLICY_OPTIONS = [
  { value: "all", label: "All policies" },
  { value: "no-train", label: "No-train" },
  { value: "may-train", label: "May-train" },
] as const;
const LESSON_QUERY_KEY = ["learning-lessons"] as const;
const IMPROVEMENT_BRANCH = "/improve/";

interface Improvement {
  readonly runId: string;
  readonly repo: string;
  readonly url: string;
  readonly title: string;
  readonly state: string;
  readonly score: number | null;
  readonly baseline: number | null;
}

function percent(value: number | null): string {
  return value === null ? "—" : `${value}%`;
}

function scoreFromTitle(title: string): number | null {
  const match = /(?:score|eval)\s*[:=]\s*(\d{1,3})(?:\s*%)?/i.exec(title);
  const value = match === null ? null : Number(match[1]);
  return value !== null && value >= 0 && value <= 100 ? value : null;
}

function baselineFromTitle(title: string): number | null {
  const match = /(?:baseline|before)\s*[:=]\s*(\d{1,3})(?:\s*%)?/i.exec(title);
  const value = match === null ? null : Number(match[1]);
  return value !== null && value >= 0 && value <= 100 ? value : null;
}

export function improvementsFromOverview(runId: string, overview: RunOverview): Improvement[] {
  return overview.pull_requests
    .filter(
      (pull) =>
        pull.branch?.includes(IMPROVEMENT_BRANCH) === true ||
        /\b(improve|learning|self-improvement)\b/i.test(pull.title ?? ""),
    )
    .map((pull) => ({
      runId,
      repo: pull.repo,
      url: pull.url,
      title: pull.title ?? `Pull request #${pull.number ?? "?"}`,
      state: pull.state ?? "open",
      score: scoreFromTitle(pull.title ?? ""),
      baseline: baselineFromTitle(pull.title ?? ""),
    }));
}

async function fetchRunOverview(runId: string): Promise<RunOverview> {
  const result = await api.request(
    "GET",
    `${apiBase()}/runs/${encodeURIComponent(runId)}/overview`,
    runOverviewSchema,
    { quiet: true },
  );
  if (result.kind !== "ok") {
    throw new ApiFailure(result);
  }
  return result.body;
}

function useImprovementRuns(runIds: readonly string[]): {
  improvements: Improvement[];
  loading: boolean;
  failed: boolean;
} {
  const result = useQuery({
    queryKey: ["learning-improvements", ...runIds],
    enabled: runIds.length > 0,
    queryFn: async () => {
      const settled = await Promise.allSettled(
        runIds.map(async (runId) => improvementsFromOverview(runId, await fetchRunOverview(runId))),
      );
      return {
        improvements: settled.flatMap((item) => (item.status === "fulfilled" ? item.value : [])),
        failed: settled.some((item) => item.status === "rejected"),
      };
    },
    staleTime: 60_000,
    retry: false,
  });
  return {
    improvements: result.data?.improvements ?? [],
    loading: result.isPending,
    failed: result.data?.failed === true || result.isError,
  };
}

function WeeklyChart({ weeks }: { weeks: readonly WeeklyOutcome[] }) {
  return (
    <div className="learning-weekly" role="img" aria-label="Weekly task success rate">
      {weeks.map((week) => (
        <div
          className="learning-week"
          key={week.key}
          title={`${formatWeekRange(week)}: ${week.success} of ${week.total} succeeded (${week.rate}%)`}
        >
          <div className="learning-week-value">{week.total === 0 ? "—" : `${week.rate}%`}</div>
          <div className="learning-week-track" aria-hidden="true">
            <span style={{ height: week.total === 0 ? "2px" : `${Math.max(6, week.rate)}%` }} />
          </div>
          <div className="learning-week-label mono">{week.label}</div>
          <div className="learning-week-count">{week.total} tasks</div>
        </div>
      ))}
    </div>
  );
}

function Leaderboard({ rows }: { rows: readonly LeaderboardRow[] }) {
  if (rows.length === 0) {
    return (
      <EmptyState title="No ranked outcomes">
        Finish a task in this data-policy scope to add its measured result.
      </EmptyState>
    );
  }
  return (
    <div className="learning-ledger" role="table" aria-label="Task routing leaderboard">
      <div className="learning-ledger-head" role="row">
        <span role="columnheader">Task kind</span>
        <span role="columnheader">Harness × model</span>
        <span role="columnheader">Policy</span>
        <span role="columnheader">Tasks</span>
        <span role="columnheader">Success</span>
      </div>
      {rows.map((row, index) => (
        <div className="learning-ledger-row" role="row" key={row.key}>
          <div role="cell" className="learning-rank-cell">
            <span className="learning-rank mono">{index + 1}</span>
            <strong>{row.taskKind}</strong>
          </div>
          <div role="cell" className="learning-route">
            <span>{row.harness}</span>
            <code>{row.model}</code>
          </div>
          <div role="cell">
            <Chip status={row.policy} />
          </div>
          <div role="cell" className="mono">
            {row.total}
          </div>
          <div role="cell" className="learning-score">
            <span className="mono">{row.rate}%</span>
            <span className="learning-meter" aria-hidden="true">
              <i style={{ width: `${row.rate}%` }} />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

function RoutingOutcomeRows({
  entries,
  busyId,
  onRevert,
}: {
  entries: readonly MemoryEntry[];
  busyId: string | null;
  onRevert: (entry: MemoryEntry) => void;
}) {
  const eligible = entries.filter((entry) => entry.id !== undefined && entry.source !== undefined);
  if (eligible.length === 0) {
    return (
      <EmptyState title="No auto-applied outcomes">External task outcomes appear here with their evidence.</EmptyState>
    );
  }
  return (
    <div className="learning-outcomes" role="list">
      {eligible.slice(0, 10).map((entry) => (
        <article className="learning-outcome" role="listitem" key={entry.id}>
          <div>
            <strong>
              {entry.profile} · {entry.task_kind ?? "task"}
            </strong>
            <span className="muted mono">
              {entry.outcome} · {entry.source}
            </span>
            <span className="muted">{JSON.stringify(entry.evidence ?? {})}</span>
          </div>
          <Button disabled={entry.reverted_at !== undefined || busyId === entry.id} onClick={() => onRevert(entry)}>
            {entry.reverted_at === undefined ? "Revert outcome" : "Reverted"}
          </Button>
        </article>
      ))}
    </div>
  );
}

function LessonRow({
  lesson,
  busy,
  onChange,
}: {
  lesson: Lesson;
  busy: boolean;
  onChange: (id: string, action: "apply" | "revert") => void;
}) {
  const action = lesson.status === "applied" ? "revert" : "apply";
  return (
    <article className={`learning-lesson is-${lesson.status}`}>
      <div className="learning-lesson-top">
        <div>
          <div className="learning-lesson-repo mono">{lesson.repo}</div>
          <h3>{lesson.text}</h3>
        </div>
        <Chip status={lesson.status} />
      </div>
      <div className="learning-lesson-foot">
        <span className="muted">
          {lesson.evidence.length} evidence {lesson.evidence.length === 1 ? "item" : "items"}
        </span>
        <Button disabled={busy} onClick={() => onChange(lesson.id, action)}>
          {lesson.status === "applied" ? "Revert lesson" : "Apply lesson"}
        </Button>
      </div>
      <ul className="learning-evidence">
        {lesson.evidence.slice(0, 3).map((item) => (
          <li key={`${item.type}:${item.id}`}>
            <code>{item.type}</code>
            <span>{item.detail}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

function ArchiveRows({ entries }: { entries: readonly LearningArchiveEntryDto[] }) {
  if (entries.length === 0) {
    return (
      <EmptyState title="No archived branches">
        Branches appear here when an improvement does not beat its baseline.
      </EmptyState>
    );
  }
  return (
    <div className="learning-archive" role="list">
      {entries.map((entry) => (
        <article className="learning-archive-row" role="listitem" key={`${entry.branch}:${entry.createdAt}`}>
          <div>
            <strong className="mono">{entry.branch}</strong>
            <span className="muted">{entry.reason}</span>
          </div>
          <div className="learning-archive-score">
            <span className="muted">Baseline</span>
            <span className="mono">
              {percent(entry.baselineScore === null ? null : Math.round(entry.baselineScore * 100))}
            </span>
            <span className="muted">Candidate</span>
            <span className="mono">
              {percent(entry.candidateScore === null ? null : Math.round(entry.candidateScore * 100))}
            </span>
          </div>
        </article>
      ))}
    </div>
  );
}

function ImprovementRows({
  improvements,
  loading,
  failed,
}: {
  improvements: readonly Improvement[];
  loading: boolean;
  failed: boolean;
}) {
  if (loading) {
    return (
      <div className="learning-pr-skeleton" aria-busy="true">
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    );
  }
  if (failed && improvements.length === 0) {
    return (
      <div className="notice" role="alert">
        Could not read run overviews. Refresh the page to retry.
      </div>
    );
  }
  if (improvements.length === 0) {
    return (
      <EmptyState title="No improvement PRs yet">
        Run the weekly improvement loop to add a branch and its eval scores here.
      </EmptyState>
    );
  }
  return (
    <div className="learning-prs" role="list">
      {failed ? (
        <div className="notice" role="status">
          Some run overviews were unavailable; showing partial PR evidence.
        </div>
      ) : null}
      {improvements.map((item) => (
        <a className="learning-pr" role="listitem" key={item.url} href={item.url} target="_blank" rel="noreferrer">
          <div>
            <span className="learning-pr-state">{item.state}</span>
            <strong>{item.title}</strong>
            <span className="muted mono">
              {item.repo} · {item.runId}
            </span>
          </div>
          <div className="learning-pr-score">
            <span className="muted">Baseline</span>
            <span className="mono">{percent(item.baseline)}</span>
            <span className="muted">Eval</span>
            <span className="mono">{percent(item.score)}</span>
          </div>
        </a>
      ))}
    </div>
  );
}

export function LearningPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const memory = useDocument("memory");
  const runs = useRuns();
  const lessons = useQuery({
    queryKey: LESSON_QUERY_KEY,
    queryFn: async () => {
      const result = await api.getLessons();
      if (result.kind !== "ok") {
        throw new ApiFailure(result);
      }
      return result.body;
    },
    staleTime: 30_000,
    retry: false,
  });
  const archive = useQuery({
    queryKey: ["learning-archive"],
    queryFn: async () => {
      const result = await api.getLearningArchive();
      if (result.kind !== "ok") {
        throw new ApiFailure(result);
      }
      return result.body;
    },
    staleTime: 30_000,
    retry: false,
  });
  const [policy, setPolicy] = useState<PolicyFilter>("all");
  const [slow, setSlow] = useState(false);
  const [busyLesson, setBusyLesson] = useState<string | null>(null);
  const [busyOutcome, setBusyOutcome] = useState<string | null>(null);
  const entries = asMemoryDocument(memory.data?.document) ?? [];
  const filteredWeeks = useMemo(() => weeklyOutcomes(entries, policy), [entries, policy]);
  const ranked = useMemo(() => leaderboard(entries, policy), [entries, policy]);
  const summary = useMemo(() => totalRate(entries, policy), [entries, policy]);
  const runIds = useMemo(() => (runs.data?.runs ?? []).slice(0, 12).map((run) => run.run_id), [runs.data?.runs]);
  const improvements = useImprovementRuns(runIds);

  useEffect(() => {
    if (!memory.isPending && !lessons.isPending && !archive.isPending) {
      setSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setSlow(true), 8_000);
    return () => window.clearTimeout(timer);
  }, [memory.isPending, lessons.isPending, archive.isPending]);

  const changeLesson = (id: string, action: "apply" | "revert"): void => {
    if (busyLesson !== null) return;
    setBusyLesson(id);
    void api
      .changeLesson(id, action)
      .then((result: ApiResult<unknown>) => {
        if (result.kind !== "ok") {
          toast("error", `Could not ${action} lesson`);
          return;
        }
        toast("ok", action === "revert" ? "Lesson reverted" : "Lesson applied");
        void queryClient.invalidateQueries({ queryKey: LESSON_QUERY_KEY });
      })
      .catch(() => {
        toast("error", `Could not ${action} lesson`);
      })
      .finally(() => setBusyLesson(null));
  };

  const revertOutcome = (entry: MemoryEntry): void => {
    if (entry.id === undefined || busyOutcome !== null) return;
    void confirm({
      title: `Revert the ${entry.profile} ${entry.outcome} outcome?`,
      body: `Future routing will ignore the outcome from ${entry.ts}. Its evidence remains in memory.json.`,
      confirmLabel: "Revert outcome",
      danger: true,
    })
      .then(async (confirmed) => {
        if (!confirmed || entry.id === undefined) return;
        setBusyOutcome(entry.id);
        const result = await api.revertLearningOutcome(entry.id);
        if (result.kind !== "ok") {
          toast("error", "Could not revert outcome");
          return;
        }
        toast("ok", "Routing outcome reverted");
        await memory.refetch();
      })
      .catch(() => {
        toast("error", "Could not revert outcome");
      })
      .finally(() => setBusyOutcome(null));
  };

  const loading = memory.isPending || lessons.isPending || archive.isPending;
  const failed = memory.isError || lessons.isError || archive.isError;
  const subtitle = loading
    ? "Loading outcomes and lessons…"
    : `${summary.total} measured tasks · ${summary.success} successes · ${ranked.length} routes`;
  return (
    <div className="learning-page">
      <PageHead
        title="Learning"
        subtitle={subtitle}
        toolbar={
          <Segmented
            label="Data policy"
            value={policy}
            options={POLICY_OPTIONS}
            onChange={(value) => setPolicy(value as PolicyFilter)}
          />
        }
      />
      {loading ? (
        <div className="learning-loading" aria-busy="true">
          <div className="learning-kpis">
            <div className="skeleton-row" />
            <div className="skeleton-row" />
            <div className="skeleton-row" />
          </div>
          <div className="learning-skeleton-panel">
            <div className="skeleton-row" />
            <div className="skeleton-row" />
            <div className="skeleton-row" />
          </div>
          {slow ? (
            <div className="notice" role="status">
              The server is slow or busy. Wait a moment, or use Refresh.
            </div>
          ) : null}
        </div>
      ) : failed ? (
        <div className="notice" role="alert">
          Learning data could not be loaded. Refresh the page to retry.
        </div>
      ) : (
        <>
          <section className="learning-kpis" aria-label="Learning summary">
            <KpiTile
              label="Success rate"
              value={`${summary.rate}%`}
              meta={`${summary.success} of ${summary.total} measured tasks`}
              tone={summary.rate >= 70 ? "ok" : "neutral"}
            />
            <KpiTile
              label="Best route"
              value={`${ranked[0]?.rate ?? 0}%`}
              meta={ranked[0] === undefined ? "No measured route yet" : `${ranked[0].harness} · ${ranked[0].model}`}
              tone="acc"
            />
            <KpiTile
              label="Active lessons"
              value={String((lessons.data ?? []).filter((lesson) => lesson.status === "applied").length)}
              meta={`${(lessons.data ?? []).filter((lesson) => lesson.status === "reverted").length} reverted`}
              tone="pu"
            />
          </section>

          <section className="learning-section">
            <div className="learning-section-head">
              <div>
                <h2>Weekly success</h2>
                <p>Measured task outcomes for the last six complete and current weeks.</p>
              </div>
              <span className="learning-source">memory.json</span>
            </div>
            <PanelBox className="learning-panel">
              <WeeklyChart weeks={filteredWeeks} />
            </PanelBox>
          </section>

          <section className="learning-section">
            <div className="learning-section-head">
              <div>
                <h2>Routing leaderboard</h2>
                <p>Ranked by observed success, then sample size.</p>
              </div>
              <span className="learning-source">task kind × harness × model</span>
            </div>
            <PanelBox className="learning-panel">
              <Leaderboard rows={ranked.slice(0, 20)} />
            </PanelBox>
          </section>

          <section className="learning-section">
            <PanelBox className="learning-panel">
              <div className="learning-section-head">
                <div>
                  <h2>Routing outcomes</h2>
                  <p>Auto-applied outcomes stay logged with evidence after a revert.</p>
                </div>
                <span className="learning-source">memory.json</span>
              </div>
              <RoutingOutcomeRows entries={entries} busyId={busyOutcome} onRevert={revertOutcome} />
            </PanelBox>
          </section>

          <section className="learning-section learning-lower">
            <PanelBox className="learning-panel learning-lessons">
              <div className="learning-section-head">
                <div>
                  <h2>Lessons</h2>
                  <p>Applied evidence can be reverted without deleting its history.</p>
                </div>
                <span className="learning-source">{lessons.data?.length ?? 0} stored</span>
              </div>
              {(lessons.data ?? []).length === 0 ? (
                <EmptyState title="No lessons yet">
                  Lessons appear after a trusted review or failed task produces evidence.
                </EmptyState>
              ) : (
                (lessons.data ?? []).map((lesson) => (
                  <LessonRow key={lesson.id} lesson={lesson} busy={busyLesson === lesson.id} onChange={changeLesson} />
                ))
              )}
            </PanelBox>
            <PanelBox className="learning-panel learning-improvements">
              <div className="learning-section-head">
                <div>
                  <h2>Improvement PRs</h2>
                  <p>Recent improvement branches with scores parsed from PR titles.</p>
                </div>
                <span className="learning-source">run overviews</span>
              </div>
              <ImprovementRows
                improvements={improvements.improvements}
                loading={runIds.length > 0 && improvements.loading}
                failed={improvements.failed}
              />
            </PanelBox>
          </section>

          <section className="learning-section">
            <PanelBox className="learning-panel learning-branch-archive">
              <div className="learning-section-head">
                <div>
                  <h2>Branch archive</h2>
                  <p>Improvement branches kept for evidence when a proposal did not beat the baseline.</p>
                </div>
                <span className="learning-source">{archive.data?.length ?? 0} branches</span>
              </div>
              <ArchiveRows entries={archive.data ?? []} />
            </PanelBox>
          </section>
        </>
      )}
    </div>
  );
}
