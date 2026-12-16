import { useDashboardHealth, useStatusSources } from "../../api/queries";
import type { HealthState } from "../../../shared/types/health";
import { DISPATCHER_SOURCE_ID, isDispatcherSourceId } from "../../../shared/sandbox";

export { DISPATCHER_SOURCE_ID };

export interface DispatcherStatus {
  readonly state: "loading" | "error" | "empty" | "ready";
  readonly message: string;
  readonly health: HealthState | null;
  readonly checkedAt: string | null;
  readonly metrics: Readonly<Record<string, unknown>>;
  readonly refetch: () => void;
}

/** Reads the dispatcher status source. `empty` means no dispatcher is registered. */
export function useDispatcherStatus(): DispatcherStatus {
  const sources = useStatusSources();
  const health = useDashboardHealth(true);
  const refetch = (): void => {
    void sources.refetch();
    void health.refetch();
  };
  const base = { refetch, health: null, checkedAt: null, metrics: {} } as const;
  if (sources.isPending) return { ...base, state: "loading", message: "Reading registered status sources" };
  if (sources.isError) return { ...base, state: "error", message: sources.error.message };
  if (!sources.data.items.some((item) => isDispatcherSourceId(item.id))) {
    return { ...base, state: "empty", message: `Register a status source with id "${DISPATCHER_SOURCE_ID}" to report the dispatcher.` };
  }
  if (health.isPending) return { ...base, state: "loading", message: "Reading dispatcher status" };
  if (health.isError) return { ...base, state: "error", message: health.error.message };
  const probe = health.data.sources.find((item) => isDispatcherSourceId(item.id));
  if (probe === undefined) return { ...base, state: "ready", health: "unknown", message: "Dispatcher registered, no probe result yet" };
  return { state: "ready", message: probe.message, health: probe.status, checkedAt: probe.checked_at, metrics: probe.metrics ?? {}, refetch };
}

export interface EgressInfo {
  readonly mode: "open" | "allowlist";
  readonly restrictedRepositories: readonly string[];
  readonly blockedRanges: readonly string[];
}

export interface GithubInfo {
  readonly account: string;
  readonly repositories: readonly string[];
  readonly warnings: readonly string[];
}

export interface PersistenceStoreInfo {
  readonly name: string;
  readonly backupBytes: number | null;
  readonly liveBytes: number | null;
}

/** What the backup CronJob last wrote (status.json), read by the dispatcher. */
export interface PersistenceInfo {
  readonly stores: readonly PersistenceStoreInfo[];
  readonly lastBackupAt: string | null;
  readonly copies: number | null;
  readonly keep: number | null;
  readonly error: string | null;
}

export interface DispatcherReport {
  /** Task counts by state (queued, running, succeeded, failed, cancelled). Null when the dispatcher did not report them. */
  readonly queue: Readonly<Record<string, number>> | null;
  readonly workers: number | null;
  readonly pullRequests: number | null;
  readonly image: string | null;
  readonly updater: string | null;
  readonly services: Readonly<Record<string, string>>;
  readonly alerts: readonly string[];
  readonly volumes: readonly { readonly name: string; readonly usedPercent: number }[];
  readonly github: GithubInfo | null;
  readonly egress: EgressInfo | null;
  readonly persistence: PersistenceInfo | null;
}

export interface FailingCheck {
  readonly name: string;
  readonly detail: string;
  readonly fix: string;
}

const VOLUME_FULL_PERCENT = 90;

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>) : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const sizeOrNull = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);

function readPersistence(value: unknown): PersistenceInfo | null {
  const source = record(value);
  if (source === null) return null;
  const stores = Array.isArray(source.stores)
    ? source.stores.flatMap((item) => {
        const store = record(item);
        return typeof store?.name === "string" ? [{ name: store.name, backupBytes: sizeOrNull(store.backupBytes), liveBytes: sizeOrNull(store.liveBytes) }] : [];
      })
    : [];
  return {
    stores,
    lastBackupAt: typeof source.lastBackupAt === "string" ? source.lastBackupAt : null,
    copies: sizeOrNull(source.copies),
    keep: sizeOrNull(source.keep),
    error: typeof source.error === "string" ? source.error : null,
  };
}

function counts(value: unknown): Record<string, number> | null {
  const source = record(value);
  if (source === null) return null;
  const result: Record<string, number> = {};
  for (const [key, count] of Object.entries(source)) if (typeof count === "number") result[key] = count;
  return result;
}

/** Reads the untrusted `metrics` object of the dispatcher status. A missing or malformed field reads as not reported. */
export function readDispatcherReport(metrics: Readonly<Record<string, unknown>>): DispatcherReport {
  const updater = record(metrics.updater);
  const github = record(metrics.github);
  const egress = record(metrics.egress);
  const services: Record<string, string> = {};
  for (const [name, value] of Object.entries(record(metrics.services) ?? {})) if (typeof value === "string") services[name] = value;
  return {
    queue: counts(metrics.queue),
    workers: typeof metrics.workers === "number" ? metrics.workers : null,
    pullRequests: Array.isArray(metrics.pull_requests) ? metrics.pull_requests.length : null,
    image: typeof metrics.image === "string" && metrics.image !== "" ? metrics.image : null,
    updater: typeof updater?.state === "string" ? updater.state : null,
    services,
    alerts: Array.isArray(metrics.alerts) ? metrics.alerts.flatMap((alert) => (typeof record(alert)?.message === "string" ? [String(record(alert)?.message)] : [])) : [],
    volumes: Array.isArray(metrics.volumes)
      ? metrics.volumes.flatMap((volume) => {
          const item = record(volume);
          return typeof item?.name === "string" && typeof item.usedPercent === "number" ? [{ name: item.name, usedPercent: item.usedPercent }] : [];
        })
      : [],
    github: github === null ? null : { account: typeof github.account === "string" ? github.account : "", repositories: strings(github.repositories), warnings: strings(github.warnings) },
    egress:
      egress === null || (egress.mode !== "open" && egress.mode !== "allowlist")
        ? null
        : { mode: egress.mode, restrictedRepositories: strings(egress.restrictedRepositories), blockedRanges: strings(egress.blockedRanges) },
    persistence: readPersistence(metrics.persistence),
  };
}

/** The checks that really fail, each with its name and the fix. A passing or unreported check is not listed. */
export function failingChecks(status: DispatcherStatus): readonly FailingCheck[] {
  if (status.state === "error") {
    return [{ name: "Dispatcher status", detail: status.message, fix: "Check that the dispatcher pod runs and that AGENT_SANDBOX_STATUS_TOKEN is set on the orch server." }];
  }
  if (status.state === "empty") {
    return [{ name: "Dispatcher registered", detail: status.message, fix: "Register the dispatcher status source, or run the install above." }];
  }
  if (status.state !== "ready") return [];
  const report = readDispatcherReport(status.metrics);
  const checks: FailingCheck[] = [];
  if (status.health === "error") {
    checks.push({ name: "Dispatcher health", detail: status.message, fix: "Open the dispatcher logs: kubectl -n agent-system logs deploy/agent-sandbox-dispatcher." });
  }
  for (const [name, value] of Object.entries(report.services)) {
    if (value !== "ok") checks.push({ name: `Service ${name}`, detail: `reports ${value}`, fix: "Open the dispatcher logs for this service and fix its configuration." });
  }
  for (const message of report.alerts) checks.push({ name: "Dispatcher alert", detail: message, fix: "Act on the alert text, then re-check." });
  if (report.updater === "failed") checks.push({ name: "Updater", detail: "the last update run failed", fix: "Read the updater job log and run the update again." });
  for (const volume of report.volumes) {
    if (volume.usedPercent >= VOLUME_FULL_PERCENT) checks.push({ name: `Volume ${volume.name}`, detail: `${volume.usedPercent}% full`, fix: "Free space on the volume or grow the claim." });
  }
  return checks;
}
