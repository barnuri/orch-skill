import type { InstallPlanRow, InstallStatus } from "../../../shared/dto/sandbox-install";
import { Button, Chip } from "../../components";
import { SetupCard } from "./SetupCard";
import { useInstaller } from "./use-installer";

const ROW_CHIP: Record<InstallPlanRow["status"], { readonly status: "done" | "waiting" | "default"; readonly label: string }> = {
  present: { status: "done", label: "present" },
  missing: { status: "waiting", label: "missing" },
  outdated: { status: "waiting", label: "outdated" },
  unknown: { status: "default", label: "unknown" },
};

const STATE_LABEL: Record<InstallStatus["state"], string> = {
  idle: "not checked",
  checking: "checking",
  ready: "plan ready",
  running: "installing",
  failed: "failed",
  done: "installed",
  resume: "restart, then run again",
};

function PlanTable({ rows }: { readonly rows: readonly InstallPlanRow[] }) {
  return (
    <div className="install-table-wrap">
      <table className="install-table">
        <thead>
          <tr><th>Item</th><th>Status</th><th>Detail</th><th>Action</th></tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.name}-${index}`}>
              <td>{row.name}</td>
              <td><Chip status={ROW_CHIP[row.status].status}>{ROW_CHIP[row.status].label}</Chip></td>
              <td>{row.detail}</td>
              <td><code>{row.action === "" ? "none" : row.action}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Helps the owner install agent-sandbox on this host. The server checks first and shows the plan.
 * Nothing runs until the owner presses Apply plan. The output streams live.
 */
export function InstallCard() {
  const { status, lines, busy, error, check, apply } = useInstaller();
  if (status === null) {
    return (
      <SetupCard title="Install" className="install-card" wide aside={error === "" ? <span className="sbx-muted">loading…</span> : undefined}>
        {error === "" ? null : <div className="install-body"><p className="install-banner is-failed" role="alert">{error}</p></div>}
      </SetupCard>
    );
  }
  const working = status.state === "running" || status.state === "checking" || busy;
  const canApply = status.plan !== null && !status.plan.upToDate && !working && status.state !== "done" && status.state !== "idle";
  const applyLabel = status.state === "resume" || status.state === "failed" ? "Apply plan again" : "Apply plan";
  return (
    <SetupCard title="Install" className="install-card" wide aside={<Chip status={status.state === "failed" ? "error" : status.state === "done" ? "done" : status.state === "idle" ? "default" : "waiting"}>{STATE_LABEL[status.state]}</Chip>}>
    <div data-state={status.state}>
      <div className="install-body">
      <p className="install-lead">
        {status.state === "idle"
          ? "Nothing has run yet. Check this host first: the check shows what is present and what is missing, and installs nothing."
          : ["checking", "ready", "running"].includes(status.state) ? status.message : ""}
      </p>
      {error === "" ? null : <p className="install-banner is-failed" role="alert">{error}</p>}
      {status.state === "failed" ? <p className="install-banner is-failed" role="alert">{status.message}</p> : null}
      {status.state === "resume" ? <p className="install-banner is-resume" role="status">{status.message}</p> : null}
      {status.state === "done" ? <p className="install-banner is-done" role="status">The install finished. Check this host again to confirm.</p> : null}
      {status.plan === null ? null : <PlanTable rows={status.plan.rows} />}
      {status.plan === null ? null : <p className="install-next"><strong>Next step:</strong> {status.plan.nextStep}</p>}
      {lines.length === 0 ? null : (
        <pre className="install-log" aria-label="Installer output" tabIndex={0}>{lines.join("\n")}</pre>
      )}
      <div className="install-actions">
        <Button variant={canApply ? undefined : "primary"} disabled={working} onClick={check}>{status.state === "idle" ? "Check this host" : "Check again"}</Button>
        <Button variant={canApply ? "primary" : undefined} disabled={!canApply} onClick={apply}>{working && status.state === "running" ? "Installing…" : applyLabel}</Button>
        <small className="install-path"><span className="sbx-key">Installer</span> <code>{status.installerDir}</code></small>
      </div>
      </div>
    </div>
    </SetupCard>
  );
}
