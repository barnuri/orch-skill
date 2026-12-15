import { useRef, useState } from "react";
import { Button, Chip, SecretField } from "../../components";
import { credentialById } from "../../../shared/credentials/credential-catalog";
import type { RankingRow, RankingTest } from "../../../shared/dto/sandbox-ranking";
import { fmtTime } from "../../lib/format";
import { CredentialRow } from "./CredentialRow";
import { SetupCard } from "./SetupCard";
import { useRanking, type RankingView } from "./use-ranking";

const STATUS_CHIP: Record<RankingRow["status"], { readonly status: string; readonly label: string }> = {
  ok: { status: "done", label: "OK" },
  needs_key: { status: "waiting", label: "Needs key" },
  needs_export: { status: "waiting", label: "Needs export" },
  invalid_key: { status: "error", label: "Invalid key" },
  failed: { status: "error", label: "Failed" },
  not_fetched: { status: "skipped", label: "Not fetched yet" },
};

const HUB_TEXT = {
  embedded: "llm-hub ranks with its built-in data",
  override: "llm-hub ranks with the file from this host",
  old_image: "llm-hub image is old: it cannot take new data",
  down: "llm-hub not reachable",
} as const;

/** Ranking sources: one row each with status, last fetch, models matched and licence, plus the refresh button. */
export function RankingCard() {
  const view = useRanking();
  const [message, setMessage] = useState("");
  if (!view.enabled) return null;
  const { ranking, loading, refresh } = view;
  const running = ranking?.refresh.state === "running";

  const aside = ranking === null ? null : <Chip status={ranking.hub.state === "override" ? "done" : ranking.hub.state === "down" || ranking.hub.state === "old_image" ? "waiting" : "skipped"}>{HUB_TEXT[ranking.hub.state]}</Chip>;
  return (
    <SetupCard
      title="Ranking data"
      hint="Public leaderboards that order the free models. Refresh fetches them and loads the result into the running llm-hub. A key or export is saved on this host and never shown again."
      aside={aside}
      wide
      className="sbx-fk-card sbx-rank-card"
    >
      {ranking === null ? <p className="sbx-muted">{loading ? "Reading the ranking sources…" : "The orch server could not read the ranking data. Reload the page."}</p> : (
        <>
          <div className="sbx-fk-toolbar">
            <Button variant="primary" disabled={running} onClick={() => void refresh().then((error) => setMessage(error ?? ""))}>{running ? "Refreshing…" : "Refresh rankings now"}</Button>
            <span className="sbx-muted" data-testid="rank-generated">{ranking.generated === null ? "No data fetched on this host yet." : `Fetched ${fmtTime(ranking.generated)}, ${ranking.models ?? 0} models.`}</span>
          </div>
          {message === "" ? null : <p className="sbx-line" role="status">{message}</p>}
          <RefreshResult refresh={ranking.refresh} />
          <ul className="sbx-fk-list" aria-label="Ranking sources">
            {ranking.rows.map((row) => <RankingRowView key={row.id} row={row} view={view} />)}
          </ul>
        </>
      )}
    </SetupCard>
  );
}

function RefreshResult({ refresh }: { readonly refresh: NonNullable<RankingView["ranking"]>["refresh"] }) {
  if (refresh.state === "idle") return null;
  return (
    <div className={`sbx-line ${refresh.state === "failed" ? "error" : ""}`} role="status" data-testid="rank-refresh">
      <p>{refresh.state === "running" ? "Refreshing: fetching every source…" : refresh.summary}</p>
      {refresh.command === "" ? null : <p className="sbx-muted">Run: <code>{refresh.command}</code></p>}
    </div>
  );
}

function RankingRowView({ row, view }: { readonly row: RankingRow; readonly view: RankingView }) {
  const entry = credentialById(row.id);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [tested, setTested] = useState<RankingTest | "running" | null>(null);
  const file = useRef<HTMLInputElement>(null);
  if (entry === undefined) return null;
  const chip = STATUS_CHIP[row.status];
  const keyed = row.kind === "ranking-source-key";
  const exported = row.kind === "ranking-source-file";

  const save = async (): Promise<void> => {
    setBusy(true);
    const error = await (keyed ? view.saveKey(row.id, secret.trim()) : view.saveExport(row.id, secret.trim()));
    setSecret("");
    setBusy(false);
    setMessage(error ?? (keyed ? "Key saved. Press Test or Refresh rankings now." : "Export saved. Press Refresh rankings now."));
  };
  const runTest = async (): Promise<void> => {
    setTested("running");
    setTested(await view.test(row.id));
  };
  const load = async (picked: File | undefined): Promise<void> => {
    if (picked !== undefined) setSecret(await picked.text());
  };

  const meta = (
    <p className="sbx-muted sbx-fk-note" data-testid={`rank-meta-${row.id}`}>
      {row.reason === "" ? "" : `${row.reason} `}
      {row.lastFetch === null ? "Last fetch: never." : `Last fetch: ${fmtTime(row.lastFetch)}.`}
      {row.modelsMatched === null ? "" : ` Models matched: ${row.modelsMatched}.`}
    </p>
  );
  return (
    <CredentialRow
      entry={entry}
      chips={<Chip status={chip.status} title={row.reason || undefined}>{chip.label}</Chip>}
      actions={<Button disabled={tested === "running"} aria-label={`Test ${row.name}`} onClick={() => void runTest()}>{tested === "running" ? "Testing…" : "Test"}</Button>}
      meta={meta}
    >
      {tested === null || tested === "running" ? null : <p className={`sbx-line sbx-fk-test ${tested.ok ? "ok" : "error"}`} role="status" data-testid={`rank-test-${row.id}`}>{tested.detail}</p>}
      {!keyed && !exported ? <p className="sbx-muted sbx-fk-note">No key needed. The data is public.</p> : (
        <div className="sbx-fk-paste">
          {keyed ? <SecretField id={`rank-key-${row.id}`} label={`${row.name} API key`} value={secret} placeholder="Paste the key" onChange={setSecret} /> : (
            <div className="secret-field">
              <label className="secret-field-label" htmlFor={`rank-export-${row.id}`}>{row.name} export (JSON or CSV with model and rating)</label>
              <div className="secret-field-control"><textarea id={`rank-export-${row.id}`} rows={4} value={secret} spellCheck={false} placeholder="Paste the export, or choose a file" onChange={(event) => setSecret(event.target.value)} /></div>
              <input ref={file} type="file" accept=".json,.csv,.txt" className="sbx-rank-file" aria-label={`${row.name} export file`} onChange={(event) => void load(event.target.files?.[0])} />
            </div>
          )}
          <div className="sbx-fk-actions">
            <Button variant="primary" disabled={busy || secret.trim().length < (keyed ? 8 : 1)} onClick={() => void save()}>{busy ? "Saving…" : keyed ? "Save key" : "Save export"}</Button>
            {row.stored ? <Button disabled={busy} onClick={() => void view.removeStored(row.id).then((error) => setMessage(error ?? "Removed."))}>Remove</Button> : null}
          </div>
          {row.stored ? <p className="sbx-muted sbx-fk-note">{keyed ? "A key is saved on this host." : "An export is saved on this host."}</p> : null}
        </div>
      )}
      {message === "" ? null : <p className="sbx-line" role="status" data-testid={`rank-message-${row.id}`}>{message}</p>}
    </CredentialRow>
  );
}
