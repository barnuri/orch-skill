import "./board.css";
import { useMemo, useState } from "react";
import { BOARD_COLUMNS, BOARD_COLUMN_LABELS, type BoardColumn } from "../../shared/board/board-column";
import type { BoardCard } from "../../shared/dto/board";
import { PageHead } from "../components/PageHead";
import { BoardCardView } from "./BoardCard";
import { BoardTraceModal } from "./BoardTraceModal";
import { loadHideDone, loadSource, saveHideDone, saveSource, type SourceFilter } from "./board-prefs";
import { useBoard } from "./queries";

const COLUMN_CAP = 50;

export function BoardPage() {
  const board = useBoard();
  const [hideDone, setHideDone] = useState(loadHideDone);
  const [source, setSource] = useState<SourceFilter>(loadSource);
  const [more, setMore] = useState<Partial<Record<BoardColumn, number>>>({});
  const [open, setOpen] = useState<BoardCard | null>(null);

  const columns = useMemo(() => {
    const out: Record<BoardColumn, BoardCard[]> = { open: [], "in-progress": [], stalled: [], "needs-me": [], cancelled: [], done: [] };
    for (const c of board.data?.cards ?? []) if (source === "all" || c.source === source) out[c.column].push(c);
    out.done.sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""));
    return out;
  }, [board.data, source]);

  const shown = BOARD_COLUMNS.filter((c) => !(hideDone && c === "done"));
  return (
    <div className="board-page">
      <PageHead
        title="Board"
        subtitle="Run nodes and sandbox tasks, by what needs to happen next."
        toolbar={
          <>
            <label>
              Source{" "}
              <select aria-label="Source filter" value={source} onChange={(e) => { const v = e.target.value as SourceFilter; setSource(v); saveSource(v); }}>
                <option value="all">All sources</option>
                <option value="run">Run nodes</option>
                <option value="sandbox">Sandbox tasks</option>
              </select>
            </label>
            <label>
              <input type="checkbox" aria-label="Hide done" checked={hideDone} onChange={(e) => { setHideDone(e.target.checked); saveHideDone(e.target.checked); }} /> Hide done
            </label>
          </>
        }
      />
      {(board.data?.unreachable ?? []).map((name) => (
        <p key={name} className="board-notice" role="status">Could not reach {name}; its cards are missing.</p>
      ))}
      {board.isError ? <p className="board-notice" role="status">Could not load the board.</p> : null}
      <div className="board-grid" style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(240px, 1fr))` }}>
        {shown.map((col) => {
          const cards = columns[col];
          const limit = COLUMN_CAP + (more[col] ?? 0);
          return (
            <section key={col} className="board-col" data-column={col}>
              <h2>{BOARD_COLUMN_LABELS[col]} <span className="board-count">{cards.length}</span></h2>
              {cards.slice(0, limit).map((c) => <BoardCardView key={`${c.source}:${c.group}:${c.id}`} card={c} onOpen={setOpen} />)}
              {cards.length > limit ? <button type="button" onClick={() => setMore({ ...more, [col]: (more[col] ?? 0) + COLUMN_CAP })}>Show {cards.length - limit} more</button> : null}
            </section>
          );
        })}
      </div>
      {open === null ? null : <BoardTraceModal card={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
