import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { BoardCard } from "../../shared/dto/board";
import { Button, useConfirm } from "../components";
import { ACTION_ALL_LABEL, cardAction, runAll } from "./board-actions";

/** "Retry all" on Failed, "Start all" on Open: runs the action on every card in the column that has one. */
export function ColumnActionButton({ cards }: { cards: readonly BoardCard[] }) {
  const targets = cards.filter((c) => cardAction(c) !== null);
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = targets[0];
  if (first === undefined) return null;
  const action = cardAction(first) ?? "retry";
  const go = async (): Promise<void> => {
    const yes = await confirm({ title: `${ACTION_ALL_LABEL[action]} (${targets.length})`, body: `${ACTION_ALL_LABEL[action]} runs on ${targets.length} cards.`, confirmLabel: ACTION_ALL_LABEL[action], danger: false });
    if (!yes) return;
    setBusy(true);
    const r = await runAll(targets);
    setBusy(false);
    setNote(r.failed > 0 ? `${r.failed} failed` : null);
    void qc.invalidateQueries({ queryKey: ["board"] });
  };
  return (
    <>
      {note === null ? null : <span className="board-col-fail-note">{note}</span>}
      <Button className="board-col-action" disabled={busy} onClick={() => { void go(); }}>{busy ? "…" : ACTION_ALL_LABEL[action]}</Button>
    </>
  );
}
