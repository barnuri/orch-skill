import { useCallback, useState } from "react";
import { failureFingerprint } from "../../shared/board/sandbox-cards";
import type { BoardCard } from "../../shared/dto/board";

export function canAcknowledge(card: BoardCard): boolean {
  return card.source === "sandbox" && card.status === "failed" && (card.column === "failed" || card.column === "needs-me");
}

function taskKey(card: BoardCard): string {
  return `orch.board.ack.v1:${JSON.stringify([card.group, card.id])}`;
}

function failureVersion(card: BoardCard): string {
  const children = (card.related_failures ?? []).map(({ id, updated, status, summary, failure_id }) =>
    JSON.stringify([id, updated, status, summary, failure_id]),
  ).sort();
  return failureFingerprint(JSON.stringify([card.updated, card.status, card.summary, card.failure_id, children]));
}

function savedVersion(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function useAcknowledgments() {
  const [changes, setChanges] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const acknowledged = useCallback((card: BoardCard): boolean => {
    if (!canAcknowledge(card)) { return false; }
    const key = taskKey(card);
    const version = changes.has(key) ? changes.get(key) : savedVersion(key);
    return version != null && version === failureVersion(card);
  }, [changes]);
  const setAcknowledged = (card: BoardCard, value: boolean): void => {
    if (!canAcknowledge(card)) { return; }
    const key = taskKey(card);
    const version = value ? failureVersion(card) : null;
    setChanges((current) => new Map(current).set(key, version));
    try {
      if (version === null) { localStorage.removeItem(key); }
      else { localStorage.setItem(key, version); }
    } catch {
      console.warn("Board acknowledgments apply only to this page because browser storage is unavailable.");
    }
  };
  return { acknowledged, setAcknowledged };
}
