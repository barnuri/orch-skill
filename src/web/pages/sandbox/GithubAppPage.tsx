import { useEffect, useState } from "react";
import { Button, Disclosure, EmptyState, PanelBox, PermissionRow, SecretField, Segmented } from "../../components";
import type { PermissionLevel } from "../../components/PermissionRow";
import { useToast } from "../../components/Toast";
import { api } from "../../api/client";
import { invalidateGitHubApp, useGitHubApp } from "../../api/queries";
import type { GitHubDeviceFlowStart } from "../../../shared/types/github";
import type { GitHubTokenValidation } from "../../../shared/types/github-token";
import { SandboxGate } from "./SandboxGate";
import { SandboxLayout } from "./SandboxLayout";

const TOKEN_PERMISSIONS = [
  { name: "Metadata", level: "read", why: "Read account and repository metadata" },
  { name: "Contents", level: "write", why: "Clone repositories and push agent branches" },
  { name: "Pull requests", level: "write", why: "Open and update pull requests" },
  { name: "Issues", level: "write", why: "Read owner tasks and update labels" },
] as const;

const APP_PERMISSIONS = [
  {
    id: "contents",
    name: "Contents",
    level: "write",
    why: "Push the agent branch",
    elevated: "Contents access outside write is not supported.",
  },
  {
    id: "pull_requests",
    name: "Pull requests",
    level: "write",
    why: "Open and update pull requests",
    elevated: "Pull request write submits work but never merges it.",
  },
  {
    id: "issues",
    name: "Issues",
    level: "write",
    why: "Read tasks, comment and set labels",
    elevated: "Issue write is required for task lifecycle updates.",
  },
  {
    id: "metadata",
    name: "Metadata",
    level: "read",
    maxLevel: "read",
    why: "Required by GitHub",
    elevated: "Metadata is always available as read.",
  },
  {
    id: "workflows",
    name: "Workflows",
    level: "none",
    maxLevel: "none",
    why: "The agent must not change CI",
    elevated: "Workflow access would let the App alter CI.",
  },
  {
    id: "administration",
    name: "Administration",
    level: "none",
    maxLevel: "none",
    why: "Repository settings stay with you",
    elevated: "Administration access would let the App change protection.",
  },
  {
    id: "secrets",
    name: "Secrets",
    level: "none",
    maxLevel: "none",
    why: "The agent must not read repository secrets",
    elevated: "Secret access exposes deployment credentials.",
  },
  {
    id: "actions",
    name: "Actions",
    level: "none",
    maxLevel: "none",
    why: "The agent must not change workflow runs",
    elevated: "Actions access can alter or cancel build work.",
  },
] as const;

type AppPermissionId = (typeof APP_PERMISSIONS)[number]["id"];
const minimalAppPermissions = (): Record<AppPermissionId, PermissionLevel> =>
  Object.fromEntries(APP_PERMISSIONS.map((item) => [item.id, item.level])) as Record<AppPermissionId, PermissionLevel>;

export function GithubAppPage() {
  const query = useGitHubApp();
  const push = useToast();
  const [token, setToken] = useState("");
  const [repositories, setRepositories] = useState("barnuri/orch-skill\nbarnuri/agent-sandbox");
  const [validation, setValidation] = useState<GitHubTokenValidation | null>(null);
  const [tokenStatus, setTokenStatus] = useState<"idle" | "testing" | "ok" | "error">("idle");
  const [preset, setPreset] = useState("minimal");
  const [permissions, setPermissions] = useState<Record<AppPermissionId, PermissionLevel>>(minimalAppPermissions);
  const [busy, setBusy] = useState(false);
  const [callbackCode] = useState(() => new URLSearchParams(location.search).get("code") ?? "");
  const [device, setDevice] = useState<GitHubDeviceFlowStart | null>(null);
  const app = query.data;
  const warning = APP_PERMISSIONS.find((item) => permissions[item.id] !== item.level);
  const state = query.isPending ? "loading" : query.isError ? "error" : "ready";

  const validateToken = async (): Promise<void> => {
    const selectedRepositories = repositories
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (token.trim().length === 0 || selectedRepositories.length === 0) {
      setTokenStatus("error");
      push("error", "Enter a token and at least one repository");
      return;
    }
    setTokenStatus("testing");
    const result = await api.validateGitHubToken(token.trim(), selectedRepositories);
    if (result.kind !== "ok") {
      setTokenStatus("error");
      push("error", "GitHub token validation failed");
      return;
    }
    setValidation(result.body);
    setTokenStatus(result.body.valid ? "ok" : "error");
    push(
      result.body.valid ? "ok" : "error",
      result.body.valid ? "GitHub token identity and access check passed" : "Review the GitHub token warnings",
    );
  };

  const create = async (): Promise<void> => {
    setBusy(true);
    const result = await api.startGitHubManifest("barnuri");
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", "Could not start the GitHub App manifest flow");
      return;
    }
    window.open(result.body.url, "_blank", "noopener,noreferrer");
    push("ok", "Open GitHub and confirm Create GitHub App");
  };

  const complete = async (code: string): Promise<void> => {
    if (code.length === 0) {
      push("error", "The GitHub callback did not include a manifest code");
      return;
    }
    setBusy(true);
    const result = await api.completeGitHubManifest(code);
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", "GitHub rejected the manifest callback code");
      return;
    }
    history.replaceState(null, "", location.pathname + location.hash);
    await invalidateGitHubApp();
    push("ok", "GitHub App credentials are stored on the orch server");
  };

  useEffect(() => {
    if (app?.configured === false && callbackCode.length > 0) {
      void complete(callbackCode);
    }
  }, [app?.configured, callbackCode]);

  const startDevice = async (): Promise<void> => {
    setBusy(true);
    const result = await api.startGitHubUserAuthorization();
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", "Could not start GitHub authorization");
      return;
    }
    setDevice(result.body);
    window.open(result.body.verification_uri, "_blank", "noopener,noreferrer");
  };

  const completeDevice = async (): Promise<void> => {
    if (device === null) return;
    setBusy(true);
    const result = await api.completeGitHubUserAuthorization(device.authorization_id);
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", "Authorize the displayed code in GitHub, then try again");
      return;
    }
    setDevice(null);
    await invalidateGitHubApp();
    push("ok", "GitHub user authorization is stored on the orch server");
  };

  return (
    <SandboxLayout
      screen="github"
      title="GitHub access"
      subtitle="Use one fine-grained barnuri token. GitHub App sandbox remains available as an advanced option."
    >
      <SandboxGate
        state={state}
        label="GitHub access"
        message={query.error instanceof Error ? query.error.message : undefined}
        onRetry={() => void query.refetch()}
      >
        <div className="sandbox-github-grid">
          <PanelBox className="sandbox-permissions">
            <div className="sandbox-permission-head">
              <div>
                <span className="eyebrow">Recommended</span>
                <h2>Create a fine-grained token</h2>
                <p>GitHub requires one manual step. Create the token for the barnuri account.</p>
              </div>
            </div>
            <ol className="sandbox-token-steps">
              <li>
                <strong>Open token settings</strong>
                <p>
                  <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
                    Create a fine-grained personal access token
                  </a>
                  . Choose a short expiry.
                </p>
              </li>
              <li>
                <strong>Select repositories</strong>
                <p>Grant access only to the repositories listed below. Do not select all repositories.</p>
              </li>
              <li>
                <strong>Set these permissions</strong>
                <div className="sandbox-token-permissions">
                  {TOKEN_PERMISSIONS.map((item) => (
                    <div className="sandbox-token-permission" key={item.name}>
                      <span>{item.name}</span>
                      <strong>{item.level}</strong>
                      <small>{item.why}</small>
                    </div>
                  ))}
                </div>
                <p>Do not grant Workflows, Actions, Administration, Secrets, Webhooks, or other permissions.</p>
              </li>
            </ol>
            <SecretField
              id="github-token"
              label="Fine-grained personal access token"
              value={token}
              placeholder="github_pat_…"
              testResult={{ status: tokenStatus }}
              onChange={(value) => {
                setToken(value);
                setValidation(null);
                setTokenStatus("idle");
              }}
              onTest={() => void validateToken()}
            />
            <label className="sandbox-repository-label" htmlFor="github-repositories">
              Selected repositories <span>One owner/name per line</span>
            </label>
            <textarea
              id="github-repositories"
              className="sandbox-repository-input"
              value={repositories}
              onChange={(event) => {
                setRepositories(event.target.value);
                setValidation(null);
              }}
              spellCheck={false}
            />
            <div className="sandbox-create">
              <Button variant="primary" disabled={tokenStatus === "testing"} onClick={() => void validateToken()}>
                {tokenStatus === "testing" ? "Validating…" : "Validate token"}
              </Button>
              <p>The orch server uses the token only for this validation request. It is never saved or returned.</p>
            </div>
          </PanelBox>
          <aside className="sandbox-github-side">
            <PanelBox className="sandbox-manifest">
              <div className="sandbox-panel-head">
                <h2>Validation result</h2>
                <span className={`chip ${validation?.valid ? "done" : validation ? "warn" : "idle"}`}>
                  {validation ? (validation.valid ? "Valid" : "Attention") : "Not checked"}
                </span>
              </div>
              {validation === null ? (
                <p>
                  Validation confirms the token account and repository visibility. GitHub does not expose fine-grained
                  write grants, so confirm Contents, Issues, and Pull requests write access in token settings when they
                  remain unverified.
                </p>
              ) : (
                <>
                  <dl className="sandbox-summary-list">
                    <div>
                      <dt>Account</dt>
                      <dd>{validation.account ?? "unknown"}</dd>
                    </div>
                    <div>
                      <dt>Repositories</dt>
                      <dd>
                        {validation.repositories.length === 0 ? "none visible" : validation.repositories.join(", ")}
                      </dd>
                    </div>
                    <div>
                      <dt>Extra permissions</dt>
                      <dd>
                        {validation.extra_permissions.length === 0 ? "none" : validation.extra_permissions.join(", ")}
                      </dd>
                    </div>
                  </dl>
                  <div className="sandbox-token-permissions">
                    {validation.permissions.map((permission) => (
                      <div className="sandbox-token-permission" key={permission.name}>
                        <span>{permission.name}</span>
                        <strong>{permission.access}</strong>
                      </div>
                    ))}
                  </div>
                  {validation.warnings.length > 0 ? (
                    <div className="sandbox-inline-warning" role="status">
                      {validation.warnings.map((item) => (
                        <p key={item}>{item}</p>
                      ))}
                    </div>
                  ) : null}
                  <p className="sandbox-validation-time">Checked {new Date(validation.checked_at).toLocaleString()}</p>
                </>
              )}
            </PanelBox>
            <PanelBox className="sandbox-manifest">
              <h2>Store and rotate</h2>
              <ol>
                <li>
                  Copy the token into <code>secrets/github-token</code>.
                </li>
                <li>Run the bootstrap command.</li>
                <li>Replace the file and repeat bootstrap before expiry.</li>
              </ol>
              <p>
                Merging remains a controller code rule. The controller never calls a merge API and rejects workflow
                changes before push.
              </p>
            </PanelBox>
          </aside>
        </div>
        <Disclosure className="sandbox-advanced-github" label="Advanced: GitHub App mode">
          <div className="sandbox-github-grid">
            {app?.configured === false ? (
              <EmptyState
                title="No GitHub App configured"
                action={
                  <Button variant="primary" onClick={() => void create()} disabled={busy}>
                    {busy ? "Starting…" : "Create GitHub App"}
                  </Button>
                }
              >
                Use this mode only after selecting <code>github.authMode=app</code>. The default token mode does not
                need these steps.
              </EmptyState>
            ) : null}
            {app?.configured === true ? (
              <>
                <PanelBox className="sandbox-permissions">
                  <div className="sandbox-permission-head">
                    <div>
                      <h2>App permissions</h2>
                      <p>The App uses the same narrow permission ceiling as token mode.</p>
                    </div>
                    <Segmented
                      label="Permission preset"
                      value={preset}
                      options={[
                        { value: "minimal", label: "Minimal (Recommended)" },
                        { value: "custom", label: "Custom" },
                      ]}
                      onChange={(value) => {
                        setPreset(value);
                        if (value === "minimal") setPermissions(minimalAppPermissions());
                      }}
                    />
                  </div>
                  {APP_PERMISSIONS.map((item) => (
                    <PermissionRow
                      key={item.id}
                      name={item.name}
                      value={permissions[item.id]}
                      maxLevel={"maxLevel" in item ? item.maxLevel : undefined}
                      why={item.why}
                      risk={permissions[item.id] === item.level ? "ok" : permissions[item.id] === "none" ? "wa" : "er"}
                      riskLabel={
                        permissions[item.id] === item.level
                          ? "minimal"
                          : permissions[item.id] === "none"
                            ? "reduced"
                            : "elevated"
                      }
                      onChange={(level) => {
                        if (("maxLevel" in item && level === "write") || item.id === "administration") return;
                        setPreset("custom");
                        setPermissions((current) => ({ ...current, [item.id]: level }));
                      }}
                    />
                  ))}
                  {warning === undefined ? null : (
                    <div className="sandbox-inline-warning" role="status">
                      <strong>Permission changed.</strong> {warning.elevated}
                    </div>
                  )}
                </PanelBox>
                <aside className="sandbox-github-side">
                  <PanelBox className="sandbox-manifest">
                    <div className="sandbox-panel-head">
                      <h2>Configured App</h2>
                      <span className="mono">#{app.id}</span>
                    </div>
                    <dl className="sandbox-summary-list">
                      <div>
                        <dt>Name</dt>
                        <dd>{app.name}</dd>
                      </div>
                      <div>
                        <dt>Slug</dt>
                        <dd className="mono">{app.slug}</dd>
                      </div>
                      <div>
                        <dt>User authorization</dt>
                        <dd>{app.has_user_token ? "stored on server" : "not completed"}</dd>
                      </div>
                    </dl>
                    <Disclosure className="sandbox-code-disclosure" label="Manifest preview">
                      <pre>{JSON.stringify(app.manifest, null, 2)}</pre>
                    </Disclosure>
                  </PanelBox>
                  <div className="sandbox-create">
                    {app.has_user_token ? (
                      <span className="chip done">User authorized</span>
                    ) : (
                      <>
                        <Button
                          variant="primary"
                          disabled={busy}
                          onClick={() => {
                            void (device === null ? startDevice() : completeDevice());
                          }}
                        >
                          {busy ? "Checking…" : device === null ? "Authorize GitHub user" : "Finish authorization"}
                        </Button>
                        {device === null ? null : (
                          <div className="sandbox-inline-warning" role="status">
                            <strong>Open GitHub and enter</strong>
                            <code>{device.user_code}</code>
                          </div>
                        )}
                        <p>The device code stays on the orch server. The browser receives only an authorization id.</p>
                      </>
                    )}
                    <p>GitHub App creation requires one owner click on GitHub.</p>
                  </div>
                </aside>
              </>
            ) : null}
          </div>
        </Disclosure>
      </SandboxGate>
    </SandboxLayout>
  );
}
