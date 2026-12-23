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

export type DoneAge = "24h" | "7d" | "30d" | "all";
export const DONE_AGES: readonly DoneAge[] = ["24h", "7d", "30d", "all"];
export const DEFAULT_DONE_AGE: DoneAge = "7d";
const DONE_AGE_MS: Record<Exclude<DoneAge, "all">, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };

/** Only Done cards are aged. The card has no separate completion time, so `updated` is the newest activity. Unknown or unparseable dates stay visible; exactly the limit stays visible. */
export function matchesDoneAge(c: Pick<BoardCard, "column" | "updated">, age: DoneAge, now: number): boolean {
  if (age === "all" || c.column !== "done" || c.updated === null) { return true; }
  const t = Date.parse(c.updated);
  return Number.isNaN(t) || now - t <= DONE_AGE_MS[age];
}
