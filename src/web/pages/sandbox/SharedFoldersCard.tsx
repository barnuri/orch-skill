import { useCallback, useEffect, useState } from "react";
import { sharedFoldersApi } from "../../api/sandbox";
import type { SharedFolderInput, SharedFolderList, SharedFolderValidation } from "../../../shared/dto/shared-folders";
import { Button, Chip } from "../../components";
import { SetupCard } from "./SetupCard";

const EMPTY = { name: "", hostPath: "", mountPath: "", purpose: "" };

function Result({ validation, hideValid = false }: { readonly validation: SharedFolderValidation; readonly hideValid?: boolean }) {
  if (hideValid && validation.ok && validation.reasons.length === 0 && (validation.warnings ?? []).length === 0) return null;
  return (
    <div className="shared-folder-result" role="status">
      {hideValid && validation.ok ? null : <Chip status={validation.ok ? "done" : "error"}>{validation.ok ? "Valid" : "Rejected"}</Chip>}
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
    <SetupCard title="Shared folders" hint="Read-only, reused by workers and chat Jobs." className="shared-folders-card" wide>
      {loadError === "" ? null : <p role="alert">{loadError}</p>}
      {list?.folders.length === 0 ? <p>No shared folders yet.</p> : null}
      {list === null || list.folders.length === 0 ? null : (
        <div className="sbx-folders" role="list" aria-label="Shared folders">
          {list.folders.map((folder) => (
            <div className="sbx-folder" role="listitem" key={folder.name}>
              <div className="sbx-folder-main">
                <div className="sbx-folder-title">
                  <strong>{folder.name}</strong>
                  <Chip status={folder.validation === undefined || folder.validation.ok ? "done" : "error"}>{folder.validation === undefined || folder.validation.ok ? "Valid" : "Rejected"}</Chip>
                </div>
                <small className="mono">{folder.hostPath === folder.mountPath ? folder.mountPath : `${folder.hostPath} → ${folder.mountPath}`}</small>
                {folder.purpose === "" ? null : <small>{folder.purpose}</small>}
                {folder.validation === undefined ? null : <Result validation={folder.validation} hideValid />}
              </div>
              <Button onClick={() => void remove(folder.name)} aria-label={`Remove ${folder.name}`}>
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
      <form
        className="shared-folder-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(true);
        }}
      >
        <label>Folder name<input placeholder="skills" value={form.name} onChange={set("name")} /></label>
        <label>Host path<input placeholder="/Users/you/sandbox/private/skills" value={form.hostPath} onChange={set("hostPath")} /></label>
        <label>Mount path<input placeholder="defaults to the host path" value={form.mountPath} onChange={set("mountPath")} /></label>
        <label>Purpose<input placeholder="what workers use it for" value={form.purpose} onChange={set("purpose")} /></label>
        <div className="shared-folder-actions">
          <Button disabled={busy} onClick={() => void submit(false)}>
            Validate
          </Button>
          <Button variant="primary" type="submit" disabled={busy}>
            Add
          </Button>
        </div>
      </form>
      {result === null ? null : <Result validation={result} />}
    </SetupCard>
  );
}
