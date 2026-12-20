import type { BoardCard } from "../dto/board";

export type LinkFilter = "all" | "has" | "none";
export type SourceFilter = "all" | "run-card" | "run" | "sandbox";
export interface BoardFilters { source: SourceFilter; pr: LinkFilter; issue: LinkFilter }
export const DEFAULT_FILTERS: BoardFilters = { source: "all", pr: "all", issue: "all" };

/** A card has a PR when it links one: sandbox task pr_url, run node PR link or handoff PR, run card = any of its nodes. */
export const hasPr = (c: Pick<BoardCard, "pr_url">): boolean => typeof c.pr_url === "string" && c.pr_url !== "";
export const hasIssue = (c: Pick<BoardCard, "issue_url">): boolean => typeof c.issue_url === "string" && c.issue_url !== "";

const linkOk = (f: LinkFilter, has: boolean): boolean => f === "all" || (f === "has" ? has : !has);
export const matchesLinks = (c: BoardCard, f: Pick<BoardFilters, "pr" | "issue">): boolean => linkOk(f.pr, hasPr(c)) && linkOk(f.issue, hasIssue(c));
export const matchesSource = (c: BoardCard, source: SourceFilter): boolean => source === "all" || c.source === source;
export function filterCandidates(cards: readonly BoardCard[], f: Pick<BoardFilters, "pr" | "issue">): readonly BoardCard[] {
  if (f.pr === "all" && f.issue === "all") { return cards; }
  return cards.flatMap((card) => {
    if (!card.related_failures?.length) { return [card]; }
    const { related_failures, ...parent } = card;
    return [parent, ...related_failures];
  });
}

export const applyFilters = (cards: readonly BoardCard[], f: BoardFilters, showTest = true): BoardCard[] =>
  filterCandidates(cards, f).filter((c) => (showTest || c.test_repo !== true) && matchesSource(c, f.source) && matchesLinks(c, f));
