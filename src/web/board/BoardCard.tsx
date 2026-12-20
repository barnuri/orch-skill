import { RefLink } from "../components/RefLink";
import { refFromUrl } from "../../shared/board/linkify";
import type { BoardCard as Card } from "../../shared/dto/board";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../components";
import { ACTION_LABEL, cardAction, runCardAction } from "./board-actions";
import { canAcknowledge } from "./acknowledgments";
import { RelatedFailures } from "./RelatedFailures";

/** `issue [owner/repo#n](url)` or `PR [owner/repo#n](url)`: the kind word sits outside the link. Falls back to the bare word for a non-GitHub URL. */
function RefChip({ kind, url }: { kind: "pr" | "issue"; url: string }) {
  const r = refFromUrl(url);
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <span className="board-ref-word">{r?.word ?? (kind === "pr" ? "PR" : "issue")}</span>{" "}
      <RefLink kind={kind} href={url}>{r?.ref ?? url}</RefLink>
    </span>
  );
}

/** Retry or Start on one card. Clicks never open the card. */
function CardActionButton({ card }: { card: Card }) {
  const action = cardAction(card);
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  if (action === null) return null;
  const go = async (): Promise<void> => {
    setState("busy");
    const ok = await runCardAction(card);
    setState(ok ? "idle" : "failed");
    void qc.invalidateQueries({ queryKey: ["board"] });
  };
  return (
    <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Button className="board-card-action" disabled={state === "busy"} onClick={() => { void go(); }}>{state === "busy" ? "…" : state === "failed" ? `${ACTION_LABEL[action]} failed` : ACTION_LABEL[action]}</Button>
    </span>
  );
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  const m = Math.round(ms / 60_000);
  if (m < 1) return `${Math.round(ms / 1000)}s`;
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function ageOf(iso: string | null, now = Date.now()): string {
  const t = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(t) ? "" : `${formatDuration(Math.max(0, now - t))} ago`;
}

function RunCardView({ card, onOpen }: { card: Card; onOpen: (card: Card) => void }) {
  const r = card.run;
  return (
    <div className="board-card" data-testid="board-card" role="button" tabIndex={0} onClick={() => onOpen(card)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(card); }}>
      <div className="board-card-top"><span className="board-badge board-badge-run-card">run</span><span>{card.status}</span></div>
      <div className="board-card-label" title={card.label}>{card.label}</div>
      <div className="board-card-meta">
        {r === undefined ? null : <span>{r.done} done · {r.running} running · {r.failed} failed</span>}
        <span>{ageOf(card.updated ?? r?.started ?? null)}</span>
        <span onClick={(e) => e.stopPropagation()}><RefLink kind="task" href={`#/run/${encodeURIComponent(card.group)}`}>run page</RefLink></span>
        {card.pr_url === null ? null : <span onClick={(e) => e.stopPropagation()}><RefChip kind="pr" url={card.pr_url} /></span>}
        {card.issue_url === null ? null : <span onClick={(e) => e.stopPropagation()}><RefChip kind="issue" url={card.issue_url} /></span>}
        <CardActionButton card={card} />
      </div>
    </div>
  );
}

interface BoardCardProps {
  readonly card: Card;
  readonly onOpen: (card: Card) => void;
  readonly acknowledged: boolean;
  readonly onAcknowledge: (card: Card, value: boolean) => void;
}

export function BoardCardView({ card, onOpen, acknowledged, onAcknowledge }: BoardCardProps) {
  if (card.source === "run-card") return <RunCardView card={card} onOpen={onOpen} />;
  return (
    <div className="board-card" data-testid="board-card" role="button" tabIndex={0} onClick={() => onOpen(card)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(card); }}>
      <div className="board-card-top">
        <span className={`board-badge board-badge-${card.source}`}>{card.source === "run" ? "run node" : "sandbox task"}</span>
        <span className="board-card-group" title={card.group_title}>{card.source === "run" ? <RefLink kind="task" href={`#/run/${encodeURIComponent(card.group)}`}>{card.group_title}</RefLink> : <RefLink kind="task" href="#/sandbox/tasks">{card.group_title}</RefLink>}</span>
      </div>
      <div className="board-card-label" title={card.label}>{card.label}</div>
      <div className="board-card-summary" title={card.summary}>{card.summary}</div>
      <RelatedFailures card={card} />
      <div className="board-card-meta">
        <span>{card.status}</span>
        {card.duration_ms === null ? null : <span>{formatDuration(card.duration_ms)}</span>}
        {card.issue_url === null ? null : <span onClick={(e) => e.stopPropagation()}><RefChip kind="issue" url={card.issue_url} /></span>}
        {card.pr_url === null ? null : <span onClick={(e) => e.stopPropagation()}><RefChip kind="pr" url={card.pr_url} /></span>}
        {acknowledged ? null : <CardActionButton card={card} />}
        {canAcknowledge(card) ? (
          <Button className="board-card-action" onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => { event.stopPropagation(); onAcknowledge(card, !acknowledged); }}>
            {acknowledged ? "Undo acknowledgment" : "Acknowledge"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
