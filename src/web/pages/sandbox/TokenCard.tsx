import { useState } from "react";
import { Chip, Disclosure, SecretField } from "../../components";
import type { SecretTestResult } from "../../components/SecretField";
import { api } from "../../api/client";
import type { GitHubTokenValidation } from "../../../shared/types/github-token";
import { SetupCard } from "./SetupCard";
import { FORBIDDEN_ENDPOINTS, forbiddenProbesPassed, readTokenStatus, type TokenPermission } from "./token-status";
import type { DispatcherStatus } from "./dispatcher-status";
import { useSandboxRepos } from "./use-sandbox-repos";

export const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

const GRANTS = [
  { name: "Metadata", access: "Read (automatic)", why: "Read account and repository metadata." },
  { name: "Contents", access: "Read and write", why: "Read code and push agent/<issue>-<slug> branches." },
  { name: "Pull requests", access: "Read and write", why: "Open pull requests and read review comments." },
  { name: "Issues", access: "Read and write", why: "Read tasks and comments, set labels, post status." },
] as const;

function accessLabel(permission: TokenPermission): string {
  return permission.access === "none" ? "no access" : permission.access;
}

function Findings({ account, repositories, permissions, warnings }: { readonly account: string | null; readonly repositories: readonly string[]; readonly permissions: readonly TokenPermission[]; readonly warnings: readonly string[] }) {
  const proofsPassed = forbiddenProbesPassed(warnings);
  return (
    <>
      <p className="sbx-line"><span className="sbx-key">Login</span> {account ?? "unknown"}</p>
      <p className="sbx-line"><span className="sbx-key">Visible repositories</span> {repositories.length === 0 ? "none" : repositories.join(", ")}</p>
      <ul className="sbx-rows" aria-label="Token permissions">
        {permissions.map((permission, index) => (
          <li key={`${permission.name}:${index}`}><div><strong>{permission.name}</strong></div><Chip status={permission.access === "write" || permission.access === "read" ? "done" : "error"}>{accessLabel(permission)}</Chip></li>
        ))}
      </ul>
      <ul className="sbx-rows" aria-label="Forbidden access checks">
        {FORBIDDEN_ENDPOINTS.map((endpoint) => (
          <li key={endpoint}><div><strong>{endpoint}</strong><small>must answer 403</small></div><Chip status={proofsPassed ? "done" : "skipped"}>{proofsPassed ? "403 as required" : "see warnings"}</Chip></li>
        ))}
      </ul>
      {warnings.length === 0 ? null : <ul className="sbx-rows" aria-label="Token warnings">{warnings.map((warning, index) => <li key={`${warning}:${index}`}><span>{warning}</span></li>)}</ul>}
    </>
  );
}

/** The low-permission GitHub token: how to create it, what the dispatcher holds now, and a check for a new one. */
export function TokenCard({ status }: { readonly status: DispatcherStatus }) {
  const repos = useSandboxRepos();
  const [token, setToken] = useState("");
  const [result, setResult] = useState<SecretTestResult>({ status: "idle" });
  const [checked, setChecked] = useState<GitHubTokenValidation | null>(null);
  const current = readTokenStatus(status.metrics);
  const names = repos.repos.map((repo) => repo.full_name);

  const test = async (): Promise<void> => {
    setResult({ status: "testing" });
    const response = await api.validateGitHubToken(token, names);
    if (response.kind !== "ok") {
      setChecked(null);
      setResult({ status: "error", message: "The check failed. Nothing was saved." });
      return;
    }
    setChecked(response.body);
    setResult({ status: response.body.valid ? "ok" : "error", message: response.body.valid ? "Token is valid. Nothing was saved." : "Token is not valid for the allowed repositories." });
  };

  return (
    <SetupCard
      title="GitHub token"
      hint="One fine-grained token for barnuri is the default GitHub access. Pull requests open as that account."
      wide
      aside={current === null || current.patValid === null ? null : <Chip status={current.patValid ? "done" : "error"}>{current.patValid ? "pat_valid true" : "pat_valid false"}</Chip>}
    >
      <Disclosure label="How to create the token">
        <ol className="sbx-steps">
          <li>Open <a href={TOKEN_URL} target="_blank" rel="noreferrer">{TOKEN_URL}</a> signed in as barnuri.</li>
          <li>Set a short expiry. Under Repository access choose Only select repositories and pick the allowed repositories.</li>
          <li>Grant only these permissions:</li>
        </ol>
        <ul className="sbx-rows" aria-label="Required token permissions">
          {GRANTS.map((grant) => <li key={grant.name}><div><strong>{grant.name}</strong><small>{grant.why}</small></div><Chip status="done">{grant.access}</Chip></li>)}
        </ul>
        <p className="sbx-muted">Do not grant Workflows, Actions, Administration, Secrets, Webhooks, Environments, Pages or Deployments. Write the token to ~/.agent-sandbox/secrets/github-token (mode 0600) and run the bootstrap, or replace the agent-system/github-token secret.</p>
      </Disclosure>
      <h3 className="sbx-subhead">Token in the cluster</h3>
      {current === null ? <p className="sbx-muted">{status.state === "ready" ? "The dispatcher does not report its GitHub token yet." : "Waiting for the dispatcher."}</p> : <Findings account={current.account} repositories={current.repositories} permissions={current.permissions} warnings={current.warnings} />}
      <h3 className="sbx-subhead">Check a token</h3>
      <SecretField id="github-token-check" label="Fine-grained token" value={token} placeholder="github_pat_…" testResult={result} onChange={(value) => { setToken(value); setResult({ status: "idle" }); setChecked(null); }} onTest={() => void test()} />
      <p className="sbx-muted">The server checks it against {names.length === 0 ? "the allowed repositories" : names.join(", ")} and never saves or returns it.</p>
      {checked === null ? null : <Findings account={checked.account} repositories={checked.repositories} permissions={checked.permissions} warnings={checked.warnings} />}
    </SetupCard>
  );
}
