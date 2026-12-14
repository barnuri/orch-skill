import { Chip } from "../../components";
import { FreeKeyRow } from "./FreeKeyRow";
import { SetupCard } from "./SetupCard";
import { useFreeKeys } from "./use-free-keys";

/** The free model keys of this host: one row per free provider, with the state llm-hub reports for it. */
export function FreeKeysCard() {
  const { enabled, keys, loading, refresh, save, remove, setDisabled } = useFreeKeys();
  if (!enabled) return null;
  const aside = keys === null ? null : <Chip status={keys.hub === "ready" ? "done" : "waiting"}>{keys.hub === "ready" ? "llm-hub reachable" : "llm-hub not reachable"}</Chip>;
  return (
    <SetupCard
      title="Free model keys"
      hint="Keys for the free providers behind free/auto and free/private. A key is saved on this host, sent to the in-cluster llm-hub and never shown again."
      aside={aside}
      wide
      className="sbx-fk-card"
    >
      {keys === null ? <p className="sbx-muted">{loading ? "Reading the llm-hub…" : "The orch server could not read the free providers."}</p> : (
        <>
          {keys.hub === "down" ? <p className="sbx-line sbx-muted">The in-cluster llm-hub does not answer, so states show Unknown. You can still save keys.</p> : null}
          <ul className="sbx-fk-list" aria-label="Free model providers">
            {keys.rows.map((row) => <FreeKeyRow key={row.provider} row={row} save={save} remove={remove} setDisabled={setDisabled} refresh={refresh} />)}
          </ul>
        </>
      )}
    </SetupCard>
  );
}
