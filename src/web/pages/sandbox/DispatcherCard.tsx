import { Button, Chip, EmptyState } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { type DispatcherStatus, failingChecks, readDispatcherReport } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";
import { StatRow, type Stat } from "./StatRow";

const QUEUE_ORDER = ["queued", "running", "succeeded", "failed", "cancelled", "closed"] as const;

function time(iso: string | null): string {
  if (iso === null) return "no check yet";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "no check yet" : `checked ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

function stats(status: DispatcherStatus): readonly Stat[] {
  const report = readDispatcherReport(status.metrics);
  const queue = QUEUE_ORDER.filter((name) => name !== "closed" || report.queue?.closed !== undefined).map((name): Stat => {
    const count = report.queue?.[name];
    return { label: name, value: count === undefined ? "–" : String(count), ...(name === "failed" && (count ?? 0) > 0 ? { tone: "error" as const } : {}) };
  });
  return [
    ...queue,
    { label: "workers", value: report.workers === null ? "–" : String(report.workers) },
    { label: "pull requests", value: report.pullRequests === null ? "–" : String(report.pullRequests) },
    { label: "updater", value: report.updater ?? "–" },
  ];
}

/** The live dispatcher: health, task counts, worker image and the checks that fail. */
export function DispatcherCard({ status }: { readonly status: DispatcherStatus }) {
  const checks = failingChecks(status);
  const report = readDispatcherReport(status.metrics);
  const aside = (
    <>
      {checks.length > 0 ? <Chip status="waiting">Needs attention</Chip> : status.state === "ready" ? <Chip status="done">Healthy</Chip> : null}
      <Button disabled={status.state === "loading"} onClick={status.refetch}>{status.state === "loading" ? "Checking…" : "Re-check"}</Button>
    </>
  );
  let body;
  if (status.state === "loading") body = <PageLoader label="Loading dispatcher status…" onRetry={status.refetch} />;
  else if (status.state === "empty") body = <EmptyState title="No dispatcher registered">{status.message}</EmptyState>;
  else if (status.state === "error") body = null;
  else {
    body = (
      <>
        <StatRow label="Dispatcher counts" stats={stats(status)} />
        <p className="sbx-line">{report.image === null || report.image.toLowerCase() === "unknown" ? null : <><span className="sbx-key">Worker image</span> <code>{report.image}</code> · </>}<span className="sbx-key">opencode</span> harness · {time(status.checkedAt)}</p>
        {Object.keys(report.services).length === 0 ? null : (
          <p className="sbx-line"><span className="sbx-key">Services</span> {Object.entries(report.services).map(([name, value]) => <Chip key={name} status={value === "ok" ? "done" : "waiting"}>{`${name}: ${value}`}</Chip>)}</p>
        )}
      </>
    );
  }
  return (
    <SetupCard title="Dispatcher" hint={status.state === "ready" ? status.message : undefined} aside={aside} wide>
      {body}
      {checks.length === 0 ? null : (
        <ul className="sbx-checks" aria-label="Failing checks">
          {checks.map((check) => (
            <li key={`${check.name}-${check.detail}`}>
              <strong>{check.name}</strong> <span className="sbx-muted">{check.detail}</span>
              <span className="sbx-fix">Fix: {check.fix}</span>
            </li>
          ))}
        </ul>
      )}
    </SetupCard>
  );
}
