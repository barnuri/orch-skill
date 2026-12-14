import { useState } from "react";
import { Button, Chip, Disclosure, SecretField } from "../../components";
import type { FreeKeyEntry, FreeKeyRow as Row, FreeKeys, FreeKeySaved } from "../../../shared/dto/sandbox-free-keys";
import { MAX_KEYS_PER_PROVIDER } from "../../../shared/free-key-providers";
import { FREE_KEY_GUIDES } from "./free-keys-catalog";

const STATE_CHIP: Record<Row["state"], { readonly status: string; readonly label: string }> = {
  ready: { status: "done", label: "Ready" },
  no_key: { status: "skipped", label: "No key" },
  cooling: { status: "waiting", label: "Cooling" },
  exhausted: { status: "waiting", label: "Exhausted" },
  unhealthy: { status: "waiting", label: "Unhealthy" },
  unknown: { status: "skipped", label: "Unknown" },
};

const KEY_CHIP: Record<FreeKeyEntry["state"], { readonly status: string; readonly label: string }> = {
  ready: { status: "done", label: "Ready" },
  cooling: { status: "waiting", label: "Cooling" },
  invalid: { status: "error", label: "Invalid" },
  disabled: { status: "skipped", label: "Disabled" },
  unknown: { status: "skipped", label: "Unknown" },
};

const POLL_MS = 3_000;
const POLL_LIMIT = 30;

interface Props {
  readonly row: Row;
  readonly save: (provider: string, input: { key: string; accountId?: string }) => Promise<FreeKeySaved | string>;
  readonly refresh: () => Promise<FreeKeys | null>;
  readonly remove: (provider: string, slot: number) => Promise<FreeKeySaved | string>;
  readonly setDisabled: (provider: string, slot: number, disabled: boolean) => Promise<FreeKeySaved | string>;
}

/** The sentence under a row after a save. It names the step that failed and never holds the key. */
function outcome(result: FreeKeySaved): string {
  if (result.error !== "") return `Key file saved. ${result.error}`;
  return "Key saved. The llm-hub restarts, which takes about 20 seconds.";
}

/** One provider: logo, name, policy, state, how to get a key and a paste box that never shows the key again. */
export function FreeKeyRow({ row, save, remove, setDisabled, refresh }: Props) {
  const guide = FREE_KEY_GUIDES[row.provider];
  const [key, setKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const chip = STATE_CHIP[row.state];
  const ready = key.trim().length >= 8 && (!row.needsAccountId || accountId.trim() !== "");

  const submit = async (): Promise<void> => {
    setBusy(true);
    setMessage("Saving…");
    const input = row.needsAccountId ? { key: key.trim(), accountId: accountId.trim() } : { key: key.trim() };
    const result = await save(row.provider, input);
    setKey("");
    if (typeof result === "string") {
      setBusy(false);
      setMessage(result);
      return;
    }
    setMessage(outcome(result));
    if (result.error === "") await settle();
    setBusy(false);
  };

  const change = async (run: () => Promise<FreeKeySaved | string>): Promise<void> => {
    setBusy(true);
    setMessage("Saving…");
    const result = await run();
    if (typeof result === "string") {
      setBusy(false);
      setMessage(result);
      return;
    }
    setMessage(outcome(result));
    if (result.error === "") await settle();
    setBusy(false);
  };

  /** Polls the state until the restarted llm-hub reports this provider. */
  const settle = async (): Promise<void> => {
    for (let attempt = 0; attempt < POLL_LIMIT; attempt += 1) {
      await new Promise((done) => setTimeout(done, POLL_MS));
      const keys = await refresh();
      const now = keys?.rows.find((candidate) => candidate.provider === row.provider);
      if (keys?.hub === "ready" && now !== undefined && now.state !== "no_key" && now.state !== "unknown") {
        setMessage(`llm-hub reports ${STATE_CHIP[now.state].label.toLowerCase()}.`);
        return;
      }
    }
    setMessage("The llm-hub did not report this provider yet. Check again in a minute.");
  };

  return (
    <li className="sbx-fk-row" data-provider={row.provider}>
      <div className="sbx-fk-head">
        <span className="sbx-fk-logo"><img src={guide.logo} alt="" width={28} height={28} /></span>
        <strong className="sbx-fk-name">{row.name}</strong>
        <span className="sbx-fk-chips">
          <Chip status={row.dataPolicy === "no-train" ? "done" : "waiting"} title={row.dataPolicy === "no-train" ? "Does not train on your prompts" : "May train on your prompts"}>{row.dataPolicy}</Chip>
          <Chip status={chip.status}>{row.state === "cooling" && row.coolingSeconds !== null ? `Cooling ${row.coolingSeconds}s` : chip.label}</Chip>
          {row.keys.length > 0 ? <Chip status="skipped">{row.keys.length === 1 ? "1 key saved" : `${row.keys.length} keys saved`}</Chip> : null}
        </span>
        <a className="sbx-fk-get" href={guide.keyUrl} target="_blank" rel="noopener noreferrer">{row.needsKey ? "Get a key" : "Open site"}</a>
      </div>
      {row.note === "" ? null : <p className="sbx-muted sbx-fk-note">{row.note}</p>}
      <Disclosure label={row.needsKey ? "How to get a key" : "Why no key is needed"}>
        <ol className="sbx-steps">{guide.steps.map((step) => <li key={step}>{step}</li>)}</ol>
        <p className="sbx-muted">Card: {guide.card}. Phone: {guide.phone}. {guide.limits}</p>
      </Disclosure>
      {row.keys.length === 0 ? null : (
        <ul className="sbx-fk-keys" aria-label={`${row.name} keys`}>
          {row.keys.map((entry) => {
            const state = KEY_CHIP[entry.state];
            const off = entry.state === "disabled";
            return (
              <li key={entry.slot} className="sbx-fk-key" data-slot={entry.slot}>
                <span className="sbx-fk-key-id">Key {entry.slot} <code>…{entry.last4}</code></span>
                <Chip status={state.status}>{entry.state === "cooling" && entry.coolingSeconds !== null ? `Cooling ${entry.coolingSeconds}s` : state.label}</Chip>
                <Button disabled={busy} onClick={() => void change(() => setDisabled(row.provider, entry.slot, !off))}>{off ? "Enable" : "Disable"}</Button>
                <Button disabled={busy} onClick={() => void change(() => remove(row.provider, entry.slot))}>Remove</Button>
              </li>
            );
          })}
        </ul>
      )}
      {!row.needsKey ? <p className="sbx-muted sbx-fk-note">No key needed. The free models work as they are.</p> : row.keys.length >= MAX_KEYS_PER_PROVIDER ? <p className="sbx-muted sbx-fk-note">{MAX_KEYS_PER_PROVIDER} keys saved. Remove one to add another.</p> : (
        <div className="sbx-fk-paste">
          {row.needsAccountId ? (
            <div className="secret-field">
              <label className="secret-field-label" htmlFor={`fk-account-${row.provider}`}>Account ID</label>
              <div className="secret-field-control"><input id={`fk-account-${row.provider}`} value={accountId} autoComplete="off" spellCheck={false} placeholder="32-character account id" onChange={(event) => setAccountId(event.target.value)} /></div>
            </div>
          ) : null}
          <SecretField id={`fk-key-${row.provider}`} label={row.keys.length === 0 ? `${row.name} API key` : `Add another ${row.name} key`} value={key} placeholder="Paste the key" onChange={setKey} />
          <div className="sbx-fk-actions">
            <Button variant="primary" disabled={busy || !ready} onClick={() => void submit()}>{busy ? "Saving…" : row.keys.length === 0 ? "Save key" : "Add key"}</Button>
          </div>
        </div>
      )}
      {message === "" ? null : <p className="sbx-line" role="status" data-testid={`fk-message-${row.provider}`}>{message}</p>}
    </li>
  );
}
