import { z } from "zod";
import type { BoardCard } from "../../shared/dto/board";
import { api } from "../api/client";
import { hostApiBase } from "../api/hosts";

export type CardAction = "retry" | "start";

/** The one action a card offers: Retry in Failed, Start for a run node in Open. Other cards offer none. */
export function cardAction(card: BoardCard): CardAction | null {
  if (card.column === "failed") return "retry";
  if (card.column === "open" && card.source === "run") return "start";
  return null;
}

export const ACTION_LABEL: Readonly<Record<CardAction, string>> = { retry: "Retry", start: "Start" };
export const ACTION_ALL_LABEL: Readonly<Record<CardAction, string>> = { retry: "Retry all", start: "Start all" };

/** Runs the card's action: run node -> `node retry` (re-queues it), run -> `run retry`, sandbox task -> task retry on its host. */
export async function runCardAction(card: BoardCard): Promise<boolean> {
  if (card.source === "run") return (await api.retryNode(card.group, card.id)).kind === "ok";
  if (card.source === "run-card") return (await api.retryRun(card.group)).kind === "ok";
  const url = `${hostApiBase(card.group)}/sandbox/tasks/${encodeURIComponent(card.id)}/retry`;
  return (await api.request("POST", url, z.any(), { body: {} })).kind === "ok";
}

/** Runs the action on every card that has one, one at a time. Returns how many succeeded. */
export async function runAll(cards: readonly BoardCard[]): Promise<{ ok: number; failed: number }> {
  let ok = 0;
  let failed = 0;
  for (const c of cards) {
    if (cardAction(c) === null) continue;
    if (await runCardAction(c)) ok += 1;
    else failed += 1;
  }
  return { ok, failed };
}
