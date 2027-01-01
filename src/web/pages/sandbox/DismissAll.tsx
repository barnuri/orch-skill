import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import { describeFailure, type NonOk } from "../../api/result";
import { Button } from "../../components";
import { viewerOffsetMinutes } from "./use-overview";
import { WAITING_QUERY_PREFIX } from "./use-waiting";

/** Marks every id from `getIds` "Not wanted" in one call, with Undo for the whole batch. It only hides rows. */
export function DismissAll({ what, getIds, onChange }: { readonly what: string; readonly getIds: () => readonly string[] | Promise<readonly string[] | null>; readonly onChange?: () => void }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const [note, setNote] = useState("");
  const apply = async (ids: readonly string[], on: boolean): Promise<void> => {
    const result = await sandboxApi.setNotWantedBulk(ids, on);
    if (result.kind !== "ok") return setNote(describeFailure(result as NonOk, "Could not save"));
    setDismissed(on ? ids : []);
    setNote(on ? `Dismissed ${ids.length}.` : `Restored ${ids.length}.`);
    await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`${hostQueryKey()}:${WAITING_QUERY_PREFIX}`) });
    onChange?.();
  };
  const run = async (ids: () => ReturnType<typeof getIds>, on: boolean): Promise<void> => {
    setBusy(true);
    const found = await ids();
    if (found === null) setNote("Could not read the waiting list");
    else if (found.length === 0) setNote("Nothing to dismiss");
    else await apply(found, on);
    setBusy(false);
  };
  return (
    <span className="sbx-test-toggle">
      <Button aria-label={`Dismiss all ${what}`} disabled={busy} onClick={() => void run(getIds, true)}>Dismiss all</Button>
      <span role="status" className="sbx-muted">{note}</span>
      {dismissed.length === 0 ? null : <Button aria-label={`Undo dismiss all ${what}`} disabled={busy} onClick={() => void run(() => dismissed, false)}>Undo all</Button>}
    </span>
  );
}

/** The ids of the rows on the Waiting list that match, read fresh. Null when the list cannot be read. */
export async function waitingIds(match: (id: string) => boolean): Promise<string[] | null> {
  const result = await sandboxApi.waiting(viewerOffsetMinutes());
  return result.kind === "ok" ? result.body.rows.filter((row) => row.not_wanted !== true && match(row.id)).map((row) => row.id) : null;
}
