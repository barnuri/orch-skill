import { Suspense, lazy, useEffect, useRef } from "react";
import type { BoardCard } from "../../shared/dto/board";
import { linkifyRefs, repoSlug } from "../../shared/board/linkify";
import { Button, RefLink } from "../components";
import { NodePanel } from "../runs/NodePanel";
import { useRun } from "../runs/queries";
import { TaskDetail } from "../pages/sandbox/TaskDetail";
import { useNodeTrace, useRunRequirements } from "./queries";

const Markdown = lazy(() => import("../chats/Markdown"));

/** Hash key of a card: `run:<run>:<node>` or `sandbox:<host>:<task>`. */
export const cardKey = (c: Pick<BoardCard, "source" | "group" | "id">): string => `${c.source}:${encodeURIComponent(c.group)}:${encodeURIComponent(c.id)}`;
export const cardHash = (c: Pick<BoardCard, "source" | "group" | "id">, sandboxPage: boolean): string => `${sandboxPage ? "#/sandbox/board" : "#/board"}?card=${cardKey(c)}`;
export function cardFromHash(hash: string): { source: "run" | "sandbox" | "run-card"; group: string; id: string } | null {
  const v = new URLSearchParams(hash.split("?")[1] ?? "").get("card");
  const m = v === null ? null : /^(run-card|run|sandbox):([^:]+):(.+)$/.exec(v);
  return m === null ? null : { source: m[1] as "run" | "sandbox" | "run-card", group: decodeURIComponent(m[2] ?? ""), id: decodeURIComponent(m[3] ?? "") };
}

/** Summary text: Markdown with PR, issue and commit references as links; plain text stays plain. */
export function SummaryText({ text, repo }: { text: string; repo: string | null }) {
  const md = /[#*_`>\[]|^\s*[-\d]+[.)]?\s/m.test(text) || /\n\n/.test(text);
  const linked = linkifyRefs(text, repo);
  if (!md && linked === text) return <p className="board-plain">{text}</p>;
  return <Suspense fallback={<p className="board-plain">{text}</p>}><Markdown text={linked} refLinks /></Suspense>;
}

function RunNodeBody({ card }: { card: BoardCard }) {
  const run = useRun(card.group);
  const trace = useNodeTrace(card.group, card.id);
  const state = run.data?.run ?? null;
  const repo = card.repo ?? repoSlug(state?.repo);
  return (
    <>
      <h3>Summary</h3>
      {trace.isLoading ? <p>Loading…</p> : trace.isError ? <p>Trace unavailable.</p> : <SummaryText text={trace.data?.handoff ?? "No handoff written"} repo={repo} />}
      {state === null ? <p>Loading run…</p> : <NodePanel run={state} selectedId={card.id} maxAttempts={3} flash={0} />}
    </>
  );
}

function Handoff({ runId, node, label }: { runId: string; node: string; label: string }) {
  const t = useNodeTrace(runId, node);
  return <><h4>{label}</h4>{t.isLoading ? <p>Loading…</p> : <SummaryText text={t.data?.handoff ?? "No handoff written"} repo={null} />}</>;
}

/** Run popup: nodes with status, requirements summary, newest handoffs as markdown. */
function RunCardBody({ card }: { card: BoardCard }) {
  const run = useRun(card.group);
  const reqs = useRunRequirements(card.group);
  const nodes = ((run.data?.run as unknown as { nodes?: { id: string; label: string; status: string; finished_at?: string | null; finished?: string | null }[] } | undefined)?.nodes) ?? [];
  const latest = nodes.filter((n) => n.status === "done").sort((a, b) => (b.finished_at ?? b.finished ?? "").localeCompare(a.finished_at ?? a.finished ?? "")).slice(0, 3);
  const counts = new Map<string, number>();
  for (const r of reqs.data ?? []) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  return (
    <>
      <h3>Nodes</h3>
      {run.isLoading ? <p>Loading…</p> : <ul className="board-run-nodes">{nodes.map((n) => <li key={n.id}><span className={`board-node-status is-${n.status}`}>{n.status}</span> <span>{n.label}</span></li>)}</ul>}
      <h3>Requirements</h3>
      <p className="board-plain">{reqs.isLoading ? "Loading…" : (reqs.data ?? []).length === 0 ? "No requirements recorded." : `${(reqs.data ?? []).length} total: ${[...counts].map(([k, v]) => `${v} ${k}`).join(", ")}`}</p>
      <h3>Latest handoffs</h3>
      {latest.length === 0 ? <p className="board-plain">No finished node yet.</p> : latest.map((n) => <Handoff key={n.id} runId={card.group} node={n.id} label={n.label} />)}
    </>
  );
}

export function BoardTraceModal({ card, acknowledged, onClose }: { card: BoardCard; acknowledged: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const isRun = card.source === "run";
  const isRunCard = card.source === "run-card";
  useEffect(() => {
    const el = dialog.current;
    if (el !== null && !el.open && typeof el.showModal === "function") el.showModal();
  }, []);
  const full = isRun || isRunCard ? `#/run/${encodeURIComponent(card.group)}` : `#/sandbox/tasks?task=${encodeURIComponent(card.id)}`;
  return (
    <dialog
      ref={dialog}
      className="board-modal"
      data-testid="board-modal"
      aria-label={card.label}
      onClose={onClose}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}
    >
      <div className="board-modal-head">
        <h2 title={card.label}>{card.label}</h2>
        <span className="board-modal-actions">
          <RefLink kind="task" href={full}>Open full page</RefLink>
          <Button onClick={onClose}>Close</Button>
        </span>
      </div>
      <p className="board-card-meta"><span>{isRunCard ? "run" : isRun ? "run node" : "sandbox task"}</span><span>{card.group_title}</span><span>{card.status}</span></p>
      {isRunCard ? <RunCardBody card={card} /> : isRun ? <RunNodeBody card={card} /> : (
        <>
          <h3>Summary</h3>
          <SummaryText text={card.summary} repo={card.repo ?? null} />
          <TaskDetail taskId={card.id} onClose={onClose} embedded hideRetry={acknowledged} />
        </>
      )}
    </dialog>
  );
}
