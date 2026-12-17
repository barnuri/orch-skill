import { useEffect, useRef } from "react";
import type { BoardCard } from "../../shared/dto/board";
import { useNodeTrace } from "./queries";

export function BoardTraceModal({ card, onClose }: { card: BoardCard; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const isRun = card.source === "run";
  const trace = useNodeTrace(isRun ? card.group : null, isRun ? card.id : null);
  useEffect(() => {
    const el = dialog.current;
    if (el !== null && !el.open && typeof el.showModal === "function") el.showModal();
  }, []);
  const t = trace.data;
  return (
    <dialog ref={dialog} className="board-modal" data-testid="board-modal" onClose={onClose}>
      <h2>{card.label}</h2>
      <p className="board-card-meta"><span>{card.source === "run" ? "run node" : "sandbox task"}</span><span>{card.group_title}</span><span>{card.status}</span></p>
      <h3>Summary</h3>
      {!isRun ? <p>{card.summary}</p> : trace.isLoading ? <p>Loading…</p> : trace.isError ? <p>Trace unavailable.</p> : <pre>{t?.handoff ?? "No handoff written"}</pre>}
      {t === undefined ? null : (
        <>
          {t.result_reason === null ? null : <><h3>Result</h3><pre>{t.result_reason}</pre></>}
          {t.error === null ? null : <><h3>Error</h3><pre>{t.error}</pre></>}
          <h3>Attempts ({t.attempts.length})</h3>
          {t.attempts.map((a, i) => <pre key={i}>{[a.finished, a.error, ...a.log_tail.slice(-10)].filter(Boolean).join("\n")}</pre>)}
          <h3>Log tail</h3>
          <pre>{t.log_tail.join("\n") || "empty"}</pre>
        </>
      )}
      <p className="board-card-meta">
        {isRun ? <a href={`#/run/${card.group}`}>Open run</a> : null}
        {card.issue_url === null ? null : <a href={card.issue_url} target="_blank" rel="noreferrer">issue</a>}
        {card.pr_url === null ? null : <a href={card.pr_url} target="_blank" rel="noreferrer">PR</a>}
      </p>
      <button type="button" onClick={onClose}>Close</button>
    </dialog>
  );
}
