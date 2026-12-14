import type { BuildInfo, DeployHistory } from "../../../shared/types/build-info";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { commitWord, when } from "./format";
import { behindCommits, busyWarning, canSetUp, commitUrl, failingChecks, gitRefusalFix, manualCommand, restartNeeded, updateLabel } from "./updates-logic";

interface Props {
  hostName: string;
  build: BuildInfo;
  history: DeployHistory | null;
  updating: boolean;
  checking: boolean;
  onUpdate: () => void;
  onCheck: () => void;
  /** The opt-in "Skip GitHub checks for this update" box; shown only when the last deploy failed on the GitHub checks. */
  skipChecks: boolean;
  onSkipChecks: (value: boolean) => void;
  /** Set when the check could not fetch origin: the shown state is the last one the host had. */
  checkError: string | null;
  /** Set for an Agent Sandbox host: Update stays off for this reason and the deploy hints do not apply. */
  sandboxBlock: string | null;
}

function Sha({ sha, repoUrl }: { sha: string; repoUrl: string | null }) {
  const url = commitUrl(repoUrl, sha);
  const short = sha.slice(0, 7);
  return url === null ? <code>{short}</code> : <a href={url} target="_blank" rel="noopener noreferrer"><code>{short}</code></a>;
}

/** Why Update now is off, or null. */
function block(build: BuildInfo): string | null {
  if (build.deploy === null && canSetUp(build)) return null;
  if (build.deploy === null) return "This host has no deploy checkout, and its server cannot create one. Update it by hand.";
  if (!build.update.available) return build.update.reason ?? "Update is not available on this host.";
  const deploy = build.deploy;
  if (deploy !== null && deploy.failed === null && (deploy.behind ?? 0) === 0) return "Already up to date with master.";
  return null;
}

export function HostDetail({ hostName, build, history, updating, checking, onUpdate, onCheck, checkError, skipChecks, onSkipChecks, sandboxBlock }: Props) {
  const deploy = build.deploy;
  const commits = behindCommits(build);
  const behind = deploy?.behind ?? 0;
  const busy = busyWarning(build);
  const needRestart = restartNeeded(build);
  const failure = history?.items.find((i) => !i.ok) ?? null;
  const reason = sandboxBlock ?? block(build);
  const checksFailing = failingChecks(deploy?.failed);
  return (
    <section aria-labelledby="updates-detail-title" className="updates-section">
      <div className="section-heading">
        <h2 id="updates-detail-title">{hostName}</h2>
        <span className="updates-actions">
          <Button disabled={checking} onClick={onCheck}>{checking ? "Checking…" : "Check now"}</Button>
          {checksFailing === null ? null : (
            <span className="updates-skip" data-testid="skip-checks">
              <Checkbox label="Skip GitHub checks for this update" checked={skipChecks} disabled={updating} onChange={onSkipChecks} />
            </span>
          )}
          <Button variant="primary" disabled={reason !== null || updating} title={reason ?? undefined} onClick={onUpdate}>{updating ? "Updating…" : updateLabel(build, "Update now")}</Button>
        </span>
      </div>
      {sandboxBlock === null && canSetUp(build) && !updating ? <p className="hint" data-testid="setup-hint">{build.update.reason}</p> : null}
      {sandboxBlock !== null || manualCommand(build) === null ? null : <p className="hint" data-testid="manual-command">Run this on the host: <code>{manualCommand(build)}</code></p>}
      {reason !== null && !updating ? <p className="hint" data-testid="update-reason">{reason}</p> : null}
      {sandboxBlock !== null || gitRefusalFix(build.error) === null ? null : (
        <p className="updates-error" role="alert" data-testid="git-refused">Git on this host refuses to read the orch folder because another user owns it. Run this on the host, then press Check now: <code>{gitRefusalFix(build.error)}</code></p>
      )}
      {checkError === null ? null : <p className="updates-error" role="alert">{checkError}</p>}
      {busy === null ? null : <p className="updates-busy" role="status"><strong>Busy.</strong> {busy}</p>}

      <dl className="updates-facts">
        <div><dt>Running</dt><dd>{deploy?.sha ? <Sha sha={deploy.sha} repoUrl={build.repo_url} /> : "—"}</dd></div>
        <div><dt>Deployed</dt><dd>{when(deploy?.deployed_at)}</dd></div>
        <div><dt>Ref</dt><dd className="mono">{deploy?.ref ?? "—"}</dd></div>
        <div><dt>Orch version</dt><dd className="mono">{build.orch_version ?? "—"}</dd></div>
        <div><dt>Server started</dt><dd>{when(build.boot_at)}</dd></div>
      </dl>

      {needRestart ? (
        <div className="updates-restart" role="status" data-testid="restart-needed">
          <strong>Restart needed.</strong> The server runs <code>{build.boot_head?.slice(0, 7)}</code>, the deployed code is <code>{deploy?.short}</code>.
          {build.missing_total > 0 ? ` ${commitWord(build.missing_total)} on disk are not in the running server.` : ""}
          {build.changed_files.count > 0 ? ` ${build.changed_files.count} source ${build.changed_files.count === 1 ? "file" : "files"} changed since it started.` : ""}
        </div>
      ) : null}

      {deploy?.failed != null ? (
        <div className="updates-fail" role="alert" data-testid="deploy-failed">
          <strong>Last deploy failed.</strong> <span className="updates-fail-reason">{deploy.failed}</span>
          {failure?.checks_url ? <> <a href={failure.checks_url} target="_blank" rel="noopener noreferrer">View the failing checks on GitHub</a></> : null}
        </div>
      ) : null}

      <h3 className="updates-sub">{behind > 0 ? `Not in this version (${behind})` : "Behind master"}</h3>
      {deploy === null ? <p className="hint">This host has no deploy record, so there is nothing to compare until it is set up.</p> : null}
      {deploy !== null && behind === 0 ? <p className="hint">Up to date with master.</p> : null}
      {commits.length > 0 ? (
        <ul className="updates-commits">
          {commits.map((c) => (
            <li key={c.sha}>
              <Sha sha={c.sha} repoUrl={build.repo_url} />
              <span className="updates-commit-subject">{c.subject}</span>
              <span className="updates-meta">{c.author === "" ? "" : `${c.author} · `}{when(c.date)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {behind > commits.length && commits.length > 0 ? <p className="hint">Showing the newest {commits.length} of {behind}.</p> : null}
    </section>
  );
}
