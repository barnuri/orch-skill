import { useState } from "react";
import { Button, Chip } from "../../components";
import type { FreeKeyRow } from "../../../shared/dto/sandbox-free-keys";
import type { FreeKeyProviderId } from "../../../shared/free-key-providers";
import { fmtTime } from "../../lib/format";

interface Props {
  readonly rows: readonly FreeKeyRow[];
  readonly order: readonly FreeKeyProviderId[];
  /** Saves the new order. Resolves to an error sentence, or null when saved. */
  readonly onReorder: (order: readonly FreeKeyProviderId[]) => Promise<string | null>;
}

/** A provider can take a request when it has a key (or needs none) and is not switched off. */
function usable(row: FreeKeyRow): boolean {
  return !row.needsKey || row.keys.some((key) => key.enabled);
}

function moved(order: readonly FreeKeyProviderId[], from: number, to: number): FreeKeyProviderId[] {
  const next = [...order];
  const [item] = next.splice(from, 1);
  if (item === undefined || to < 0 || to >= order.length) return [...order];
  next.splice(to, 0, item);
  return next;
}

function whenLabel(row: FreeKeyRow): string {
  if (row.cooledUntilMs !== null) return `cools until ${fmtTime(new Date(row.cooledUntilMs).toISOString())}`;
  return row.coolingSeconds === null ? "cooling" : `cools for ${row.coolingSeconds}s`;
}

/** The order free/auto tries providers in, who serves now and who cools until when. Up and down buttons or drag reorder it. */
export function FreeKeysChain({ rows, order, onReorder }: Props) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const byId = new Map(rows.map((row) => [row.provider, row] as const));
  const chain = order.flatMap((id) => byId.get(id) ?? []);
  const serving = chain.find((row) => row.state === "ready" && usable(row));

  const apply = async (next: readonly FreeKeyProviderId[]): Promise<void> => {
    setBusy(true);
    const error = await onReorder(next);
    setMessage(error ?? "Order saved.");
    setBusy(false);
  };

  return (
    <section className="sbx-chain" aria-label="Provider chain">
      <h3 className="sbx-chain-title">Chain for free/auto</h3>
      {serving === undefined ? (
        <p className="sbx-line sbx-chain-now" role="status" data-testid="chain-now">Nothing can serve now. Save a key for a provider below, or wait for a cooling one.</p>
      ) : (
        <p className="sbx-line sbx-chain-now" role="status" data-testid="chain-now">Serves now: <strong>{serving.name}</strong></p>
      )}
      <ol className="sbx-chain-list">
        {chain.map((row, index) => {
          const isServing = serving?.provider === row.provider;
          return (
            <li
              key={row.provider}
              className="sbx-chain-item"
              data-provider={row.provider}
              data-serving={isServing}
              draggable={!busy}
              onDragStart={() => setDragFrom(index)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (dragFrom !== null && dragFrom !== index) void apply(moved(order, dragFrom, index));
                setDragFrom(null);
              }}
            >
              <span className="sbx-chain-rank" aria-hidden="true">{index + 1}</span>
              <span className="sbx-chain-name">{row.name}</span>
              {isServing ? <Chip status="done">Serving</Chip> : null}
              {row.state === "cooling" ? <Chip status="waiting" title={row.cooldownReason === "" ? undefined : row.cooldownReason}>{whenLabel(row)}</Chip> : null}
              {!usable(row) ? <Chip status="skipped">No key</Chip> : null}
              {row.dataPolicy === "may-train" ? <Chip status="waiting" title="Never used by free/private">may-train</Chip> : null}
              <span className="sbx-chain-move">
                <Button disabled={busy || index === 0} aria-label={`Move ${row.name} up`} onClick={() => void apply(moved(order, index, index - 1))}>Up</Button>
                <Button disabled={busy || index === chain.length - 1} aria-label={`Move ${row.name} down`} onClick={() => void apply(moved(order, index, index + 1))}>Down</Button>
              </span>
            </li>
          );
        })}
      </ol>
      {message === "" ? null : <p className="sbx-line" role="status" data-testid="chain-message">{message}</p>}
    </section>
  );
}
