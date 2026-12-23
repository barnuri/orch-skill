import "./board.css";
import { useEffect, useMemo, useState } from "react";
import { BOARD_COLUMNS, BOARD_COLUMN_LABELS, type BoardColumn } from "../../shared/board/board-column";
import type { BoardCard } from "../../shared/dto/board";
import { PageHead } from "../components/PageHead";
import { Button, Segmented, Select, Toggle } from "../components";
import { BoardCardView } from "./BoardCard";
import { useAcknowledgments } from "./acknowledgments";
import { BoardTraceModal, cardFromHash, cardHash, cardKey } from "./BoardTraceModal";
import { HIDE_DONE_KEY, SANDBOX_HIDE_DONE_KEY, loadHideDone, loadSource, saveHideDone, saveSource, type SourceFilter } from "./board-prefs";
import { DONE_AGE_KEY, SANDBOX_DONE_AGE_KEY, loadDoneAge, saveDoneAge, LINK_KEY, SANDBOX_LINK_KEY, loadLinkFilters, saveLinkFilters, visibleColumns } from "./board-prefs";
import { DONE_AGES, matchesDoneAge, type DoneAge, applyFilters, filterCandidates, matchesLinks, matchesSource, type LinkFilter } from "../../shared/board/board-filters";
import { useBoard } from "./queries";
import { ColumnActionButton } from "./ColumnActionButton";
import { ShowTestToggle } from "../pages/sandbox/ShowTestToggle";
import { useShowTest } from "../pages/sandbox/show-test-repos";

const COLUMN_CAP = 50;

/** `preset="sandbox"` is the Sandbox > Board page: the source is fixed to sandbox tasks (hidden) and filters are stored under their own key. */
export function BoardPage({ preset }: { preset?: "sandbox" }) {
  const board = useBoard();
  const showTest = useShowTest();
  const doneKey = preset === "sandbox" ? SANDBOX_HIDE_DONE_KEY : HIDE_DONE_KEY;
  const [hideDone, setHideDone] = useState(() => loadHideDone(doneKey));
  const ageKey = preset === "sandbox" ? SANDBOX_DONE_AGE_KEY : DONE_AGE_KEY;
  const [doneAge, setDoneAge] = useState<DoneAge>(() => loadDoneAge(ageKey));
  const [savedSource, setSource] = useState<SourceFilter>(loadSource);
  const source: SourceFilter = preset === "sandbox" ? "sandbox" : savedSource;
  const linkKey = preset === "sandbox" ? SANDBOX_LINK_KEY : LINK_KEY;
  const [links, setLinks] = useState(() => loadLinkFilters(linkKey));
  const setLink = (k: "pr" | "issue", v: string): void => { const n = { ...links, [k]: v as LinkFilter }; setLinks(n); saveLinkFilters(n, linkKey); };
  const [more, setMore] = useState<Partial<Record<BoardColumn, number>>>({});
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const wanted = cardFromHash(hash);
  const cards = board.data?.cards;
  const [now] = useState(() => Date.now());
  const filtered = useMemo(() => applyFilters(cards ?? [], { source, ...links }, showTest).filter((c) => matchesDoneAge(c, doneAge, now)), [cards, source, links, showTest, doneAge, now]);
  const bySource = useMemo(() => filterCandidates(cards ?? [], links).filter((card) => matchesSource(card, source)), [cards, links, source]);
  const matchesHash = (card: BoardCard): boolean => card.source === wanted?.source && card.group === wanted.group && card.id === wanted.id;
  const open = wanted === null ? null : filtered.find(matchesHash) ?? cards?.find(matchesHash) ?? null;
  const setOpen = (c: BoardCard | null): void => {
    const base = preset === "sandbox" ? "#/sandbox/board" : "#/board";
    const next = c === null ? base : cardHash(c, preset === "sandbox");
    window.location.hash = next;
    setHash(next);
  };

  const { acknowledged, setAcknowledged } = useAcknowledgments();
  const groups = useMemo(() => new Map(cards?.filter((card) => card.related_failures?.length).map((card) => [cardKey(card), card])), [cards]);
  const original = (card: BoardCard): BoardCard => groups.get(cardKey(card)) ?? card;
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const { columns, acknowledgedCards } = useMemo(() => {
    const out: Record<BoardColumn, BoardCard[]> = { open: [], "in-progress": [], stalled: [], "needs-me": [], failed: [], cancelled: [], done: [] };
    const acknowledgedCards = new Set<BoardCard>();
    for (const card of filtered) {
      if (acknowledged(original(card))) { acknowledgedCards.add(card); }
      if (showAcknowledged || !acknowledgedCards.has(card)) { out[card.column].push(card); }
    }
    out.done.sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""));
    return { columns: out, acknowledgedCards };
  }, [filtered, groups, acknowledged, showAcknowledged]);
  const hidden = useMemo(() => bySource.filter((card) => !matchesLinks(card, links)).length, [bySource, links]);
  const hiddenTest = useMemo(() => (showTest ? 0 : bySource.filter((c) => c.test_repo === true).length), [bySource, showTest]);

  const shown = visibleColumns(hideDone);
  return (
    <div className="board-page">
      <PageHead
        title="Board"
        subtitle="Runs, run nodes and sandbox tasks, by what needs to happen next."
        toolbar={
          <>
            {preset === "sandbox" ? null : (
              <span className="board-tool">
                <span>Source</span>
                <Select
                  aria-label="Source filter"
                  value={source}
                  onChange={(v) => { setSource(v as SourceFilter); saveSource(v as SourceFilter); }}
                  options={[{ value: "all", label: "All sources" }, { value: "run-card", label: "Runs" }, { value: "run", label: "Run nodes" }, { value: "sandbox", label: "Sandbox tasks" }]}
                />
              </span>
            )}
            {(["pr", "issue"] as const).map((k) => (
              <span className="board-tool" key={k}>
                <span>{k === "pr" ? "Pull request" : "Issue"}</span>
                <Segmented label={k === "pr" ? "Pull request filter" : "Issue filter"} value={links[k]} onChange={(v) => setLink(k, v)} options={[{ value: "all", label: "All" }, { value: "has", label: "Has" }, { value: "none", label: "Has not" }]} />
              </span>
            ))}
            <span className="board-tool"><ShowTestToggle hidden={hiddenTest} /></span>
            {acknowledgedCards.size > 0 || showAcknowledged ? (
              <span className="board-tool">
                <Toggle label="Show acknowledged failures" on={showAcknowledged} onChange={setShowAcknowledged} />
                <span>Show acknowledged failures ({acknowledgedCards.size})</span>
              </span>
            ) : null}
            <span className="board-tool">
              <span>Done age</span>
              <Segmented label="Done age filter" value={doneAge} onChange={(v) => { setDoneAge(v as DoneAge); saveDoneAge(v as DoneAge, ageKey); }} options={DONE_AGES.map((a) => ({ value: a, label: { "24h": "Last 24h", "7d": "7 days", "30d": "30 days", all: "All" }[a] }))} />
            </span>
            <span className="board-tool">
              <Toggle label="Hide done & cancelled" on={hideDone} onChange={(v) => { setHideDone(v); saveHideDone(v, doneKey); }} />
              <span>Hide done &amp; cancelled</span>
            </span>
          </>
        }
      />
      {hidden > 0 ? <div className="board-hidden" role="status"><span>{hidden} hidden by filters</span><Button onClick={() => { const n = { pr: "all" as const, issue: "all" as const }; setLinks(n); saveLinkFilters(n, linkKey); }}>Clear</Button></div> : null}
      {board.data?.invalid === undefined ? null : <div className="board-notice is-warn" role="alert"><span>{board.data.invalid}</span><Button onClick={() => { void board.refetch(); }}>Retry</Button></div>}
      {(board.data?.unreachable ?? []).map((name) => (
        <div key={name} className="board-notice is-warn" role="alert">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2 1.5 13.5h13zM8 6.5v3.5M8 12v.01" /></svg>
          <span>Could not reach {name === "This host" ? "this host" : name}; its cards are missing.</span>
          <Button onClick={() => { void board.refetch(); }}>Retry</Button>
        </div>
      ))}
      {board.isError ? <div className="board-notice is-warn" role="alert"><span>Could not load the board.</span><Button onClick={() => { void board.refetch(); }}>Retry</Button></div> : null}
      <div className="board-scroll" tabIndex={0} role="region" aria-label="Board columns">
      <div className="board-grid" style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(138px, 1fr))` }}>
        {shown.map((col) => {
          const cards = columns[col];
          const limit = COLUMN_CAP + (more[col] ?? 0);
          return (
            <section key={col} className="board-col" data-column={col}>
              <h2><span>{BOARD_COLUMN_LABELS[col]}</span> <span className="board-col-head"><ColumnActionButton cards={cards.filter((card) => !acknowledgedCards.has(card))} /><span className="board-count">{cards.length}</span></span></h2>
              {cards.slice(0, limit).map((c) => (
                <BoardCardView key={`${c.source}:${c.group}:${c.id}`} card={c} onOpen={setOpen}
                  acknowledged={acknowledgedCards.has(c)} onAcknowledge={(card, value) => setAcknowledged(original(card), value)} />
              ))}
              {cards.length > limit ? <button type="button" onClick={() => setMore({ ...more, [col]: (more[col] ?? 0) + COLUMN_CAP })}>Show {cards.length - limit} more</button> : null}
            </section>
          );
        })}
      </div>
      </div>
      {open === null ? null : <BoardTraceModal card={open} acknowledged={acknowledged(original(open))} onClose={() => setOpen(null)} />}
    </div>
  );
}
