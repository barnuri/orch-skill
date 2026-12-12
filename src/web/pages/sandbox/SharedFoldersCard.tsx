import { useCallback, useEffect, useState } from "react";
import { sharedFoldersApi } from "../../api/sandbox";
import type { SharedFolderInput, SharedFolderList, SharedFolderValidation } from "../../../shared/dto/shared-folders";
import { Button, Chip, PanelBox } from "../../components";

const EMPTY = { name: "", hostPath: "", mountPath: "", purpose: "" };

function Result({ validation }: { readonly validation: SharedFolderValidation }) {
  return (
    <div className="shared-folder-result" role="status">
      <Chip status={validation.ok ? "done" : "error"}>{validation.ok ? "Valid" : "Rejected"}</Chip>
      <ul>
        {validation.reasons.map((reason) => (
          <li key={`${reason.code}-${reason.message}`}>{reason.message}</li>
        ))}
        {validation.warnings?.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}

/** Lists, validates, adds and removes the read-only host folders that sandbox workers reuse. */
export function SharedFoldersCard() {
  const [list, setList] = useState<SharedFolderList | null>(null);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState(EMPTY);
  const [result, setResult] = useState<SharedFolderValidation | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const reply = await sharedFoldersApi.list();
    if (reply.kind === "ok") {
      setList(reply.body);
      setLoadError("");
    } else {
      setLoadError(reply.kind === "failed" ? reply.message : "The folder list was rejected.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const entry = (): SharedFolderInput => ({
    name: form.name.trim(),
    hostPath: form.hostPath.trim(),
    mountPath: form.mountPath.trim() === "" ? form.hostPath.trim() : form.mountPath.trim(),
    readOnly: true,
    purpose: form.purpose.trim(),
  });
  const set = (key: keyof typeof EMPTY) => (event: { target: { value: string } }) => {
    setForm({ ...form, [key]: event.target.value });
  };
  const submit = async (save: boolean): Promise<void> => {
    setBusy(true);
    const reply = await (save ? sharedFoldersApi.add(entry()) : sharedFoldersApi.validate(entry()));
    setBusy(false);
    if (reply.kind === "failed") {
      setResult({ ok: false, reasons: [{ code: "failed", message: reply.message }], warnings: [] });
      return;
    }
    setResult(reply.body);
    if (save && reply.kind === "ok") {
      setForm(EMPTY);
      await load();
    }
  };
  const remove = async (name: string): Promise<void> => {
    const reply = await sharedFoldersApi.remove(name);
    if (reply.kind === "ok") await load();
    else setLoadError(reply.kind === "failed" ? reply.message : "The folder could not be removed.");
  };

  return (
    <PanelBox className="sandbox-check-list shared-folders-card">
      <div className="sandbox-panel-head">
        <h2>Shared folders</h2>
        <span>read-only, reused by workers and chat Jobs</span>
      </div>
      {loadError === "" ? null : <p role="alert">{loadError}</p>}
      {list?.folders.length === 0 ? <p>No shared folders yet.</p> : null}
      {list?.folders.map((folder) => (
        <div className="sandbox-check-row" key={folder.name}>
          <span aria-hidden="true">•</span>
          <span>
            <strong>{folder.name}</strong>
            <small>
              {folder.hostPath} → {folder.mountPath} · {folder.purpose}
            </small>
            {folder.validation === undefined ? null : <Result validation={folder.validation} />}
          </span>
          <Button onClick={() => void remove(folder.name)} aria-label={`Remove ${folder.name}`}>
            Remove
          </Button>
        </div>
      ))}
      <form
        className="shared-folder-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(true);
        }}
      >
        <input aria-label="Folder name" placeholder="name (skills)" value={form.name} onChange={set("name")} />
        <input aria-label="Host path" placeholder="/Users/you/sandbox/private/skills" value={form.hostPath} onChange={set("hostPath")} />
        <input aria-label="Mount path" placeholder="mount path (defaults to the host path)" value={form.mountPath} onChange={set("mountPath")} />
        <input aria-label="Purpose" placeholder="purpose" value={form.purpose} onChange={set("purpose")} />
        <Button disabled={busy} onClick={() => void submit(false)}>
          Validate
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          Add
        </Button>
      </form>
      {result === null ? null : <Result validation={result} />}
    </PanelBox>
  );
}
