import { Suspense, lazy, useEffect, useRef } from "react";
import type { BoardCard } from "../../shared/dto/board";
import { linkifyRefs, repoSlug } from "../../shared/board/linkify";
import { Button, RefLink } from "../components";
import { NodePanel } from "../runs/NodePanel";
import { useRun } from "../runs/queries";
import { TaskDetail } from "../pages/sandbox/TaskDetail";
import { useNodeTrace } from "./queries";

const Markdown = lazy(() => import("../chats/Markdown"));

/** Hash key of a card: `run:<run>:<node>` or `sandbox:<host>:<task>`. */
export const cardKey = (c: Pick<BoardCard, "source" | "group" | "id">): string => `${c.source}:${encodeURIComponent(c.group)}:${encodeURIComponent(c.id)}`;
export const cardHash = (c: Pick<BoardCard, "source" | "group" | "id">, sandboxPage: boolean): string => `${sandboxPage ? "#/sandbox/board" : "#/board"}?card=${cardKey(c)}`;
export function cardFromHash(hash: string): { source: "run" | "sandbox"; group: string; id: string } | null {
  const v = new URLSearchParams(hash.split("?")[1] ?? "").get("card");
  const m = v === null ? null : /^(run|sandbox):([^:]+):(.+)$/.exec(v);
  return m === null ? null : { source: m[1] as "run" | "sandbox", group: decodeURIComponent(m[2] ?? ""), id: decodeURIComponent(m[3] ?? "") };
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

export function BoardTraceModal({ card, onClose }: { card: BoardCard; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const isRun = card.source === "run";
  useEffect(() => {
    const el = dialog.current;
    if (el !== null && !el.open && typeof el.showModal === "function") el.showModal();
  }, []);
  const full = isRun ? `#/run/${encodeURIComponent(card.group)}` : `#/sandbox/tasks?task=${encodeURIComponent(card.id)}`;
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
      <p className="board-card-meta"><span>{isRun ? "run node" : "sandbox task"}</span><span>{card.group_title}</span><span>{card.status}</span></p>
      {isRun ? <RunNodeBody card={card} /> : (
        <>
          <h3>Summary</h3>
          <SummaryText text={card.summary} repo={card.repo ?? null} />
          <TaskDetail taskId={card.id} onClose={onClose} embedded />
        </>
      )}
    </dialog>
  );
}
