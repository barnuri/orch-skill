import { Chip } from "../../components";
import type { PersistenceInfo } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";

const LABEL: Readonly<Record<string, string>> = {
  "controller-db": "Dispatcher tasks",
  "orch-home": "Orch runs",
  "llm-hub-data": "LLM Hub store",
  "harness-logins": "Harness logins",
  secrets: "Secrets",
  backups: "Backups",
};

/** A backup older than this is stale: the CronJob runs once a day. */
const STALE_MS = 26 * 3600_000;

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function backupAge(lastBackupAt: string | null, now = Date.now()): { readonly text: string; readonly stale: boolean } {
  if (lastBackupAt === null) return { text: "never", stale: true };
  const at = Date.parse(lastBackupAt);
  if (Number.isNaN(at)) return { text: "unknown", stale: true };
  const hours = Math.max(0, Math.round((now - at) / 3600_000));
  return { text: hours < 1 ? "under 1 h ago" : `${hours} h ago`, stale: now - at > STALE_MS };
}

/** Setup > Persistence: every persisted store, its size and the last backup time. */
export function PersistenceCard({ persistence, now }: { readonly persistence: PersistenceInfo | null; readonly now?: number }) {
  if (persistence === null) {
    return (
      <SetupCard title="Persistence" hint="Volumes that survive restarts, upgrades and image rebuilds.">
        <p className="sbx-muted">The dispatcher does not report persistence yet (older image).</p>
      </SetupCard>
    );
  }
  const age = backupAge(persistence.lastBackupAt, now);
  const aside = <Chip status={age.stale ? "waiting" : "done"}>{age.stale ? "Backup stale" : "Backed up"}</Chip>;
  return (
    <SetupCard title="Persistence" hint="Volumes that survive restarts, upgrades and image rebuilds. Daily backup to the node, copied to the host drive." aside={aside}>
      <p className="sbx-line">
        <span className="sbx-key">Last backup</span> <strong>{persistence.lastBackupAt ?? "never"}</strong> · {age.text}
        {persistence.copies === null ? null : <> · {persistence.copies}{persistence.keep === null ? "" : ` of ${persistence.keep}`} copies</>}
      </p>
      {persistence.error === null ? null : <p className="sbx-line sbx-muted">{persistence.error}</p>}
      <table className="install-table" aria-label="Persisted stores">
        <thead>
          <tr><th>Store</th><th>Size now</th><th>Size at backup</th></tr>
        </thead>
        <tbody>
          {persistence.stores.map((store) => (
            <tr key={store.name} data-store={store.name}>
              <td>{LABEL[store.name] ?? store.name} <code>{store.name}</code></td>
              <td>{store.liveBytes === null ? "—" : formatBytes(store.liveBytes)}</td>
              <td>{formatBytes(store.backupBytes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </SetupCard>
  );
}
