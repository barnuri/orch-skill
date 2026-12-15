import { suffixText, useShowKeySuffixes } from "./key-suffix";
import { useState } from "react";
import { Button, Disclosure } from "../../components";
import type { FreeKeyImported, FreeKeyImportInput } from "../../../shared/dto/sandbox-free-keys";
import { FREE_KEY_PROVIDERS } from "../../../shared/free-key-providers";
import { parseImport, type ParsedImport } from "./free-keys-import";

interface Props {
  readonly onImport: (input: FreeKeyImportInput) => Promise<FreeKeyImported | string>;
}

const STATUS_TEXT: Readonly<Record<FreeKeyImported["results"][number]["status"], string>> = {
  saved: "saved",
  duplicate: "already saved",
  limit: "five keys already",
  needs_account_id: "needs the account id (add CLOUDFLARE_ACCOUNT_ID=...)",
  no_key_needed: "needs no key",
};

const NAME = new Map(FREE_KEY_PROVIDERS.map((provider) => [provider.id, provider.name] as const));

/** Paste a .env-style block or a list. It is parsed in the browser, shown by provider and last 4 characters, and never echoed back. */
export function FreeKeysImport({ onImport }: Props) {
  const [showSuffix] = useShowKeySuffixes();
  const [text, setText] = useState("");
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const read = (): void => {
    setParsed(parseImport(text));
    setText("");
    setMessage("");
  };

  const confirm = async (): Promise<void> => {
    if (parsed === null || parsed.lines.length === 0) return;
    setBusy(true);
    setMessage("Importing…");
    const items = parsed.lines.map((line) => ({ provider: line.provider, key: line.key, ...(line.accountId === undefined ? {} : { accountId: line.accountId }) }));
    setParsed(null);
    const result = await onImport({ items });
    setBusy(false);
    if (typeof result === "string") {
      setMessage(result);
      return;
    }
    const summary = result.results.map((item) => `${NAME.get(item.provider) ?? item.provider}: ${STATUS_TEXT[item.status]}`).join(". ");
    setMessage(result.error === "" ? `${summary}. The llm-hub restarts, which takes about 20 seconds.` : `${summary}. Key files saved. ${result.error}`);
  };

  return (
    <Disclosure label="Import keys from a .env block or a list">
      <div className="sbx-import">
        <label className="secret-field-label" htmlFor="fk-import-text">Paste lines such as GROQ_API_KEY=… or provider: key</label>
        <textarea id="fk-import-text" className="sbx-import-text" value={text} rows={5} autoComplete="off" spellCheck={false} placeholder={"GROQ_API_KEY=...\nZAI_API_KEY=...\nnvidia: ..."} onChange={(event) => setText(event.target.value)} />
        <div className="sbx-fk-actions">
          <Button disabled={busy || text.trim() === ""} onClick={read}>Read keys</Button>
        </div>
        {parsed === null ? null : (
          <div className="sbx-import-confirm" data-testid="import-confirm">
            {parsed.lines.length === 0 ? (
              <p className="sbx-line">No provider found. Name each line like GROQ_API_KEY=… or start it with the provider name. Supported: {FREE_KEY_PROVIDERS.filter((p) => p.needsKey).map((p) => p.id).join(", ")}.</p>
            ) : (
              <>
                <p className="sbx-line">Found {parsed.lines.length} key{parsed.lines.length === 1 ? "" : "s"}. Check the providers, then confirm.{parsed.unknown > 0 ? ` ${parsed.unknown} line${parsed.unknown === 1 ? "" : "s"} named no known provider and will be skipped.` : ""}</p>
                <ul className="sbx-import-list">
                  {parsed.lines.map((line, index) => <li key={`${line.provider}-${index}`}><strong>{NAME.get(line.provider) ?? line.provider}</strong> <code>…{suffixText(line.last4, showSuffix)}</code></li>)}
                </ul>
                <div className="sbx-fk-actions">
                  <Button variant="primary" disabled={busy} onClick={() => void confirm()}>Import {parsed.lines.length} key{parsed.lines.length === 1 ? "" : "s"}</Button>
                  <Button disabled={busy} onClick={() => setParsed(null)}>Cancel</Button>
                </div>
              </>
            )}
          </div>
        )}
        {message === "" ? null : <p className="sbx-line" role="status" data-testid="import-message">{message}</p>}
      </div>
    </Disclosure>
  );
}
