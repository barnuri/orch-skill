import { useEffect, useState } from "react";
import { Button, EmptyState, PanelBox, PermissionRow, Segmented } from "../../components";
import type { PermissionLevel } from "../../components/PermissionRow";
import { useToast } from "../../components/Toast";
import { api } from "../../api/client";
import { invalidateGitHubApp, useGitHubApp } from "../../api/queries";
import type { GitHubDeviceFlowStart } from "../../../shared/types/github";
import { SetupGate } from "./SetupGate";
import { SetupLayout } from "./SetupLayout";

const PERMISSIONS = [
  { id: "contents", name: "Contents", level: "write", why: "Push the agent branch", elevated: "Contents access outside write is not supported." },
  { id: "pull_requests", name: "Pull requests", level: "write", why: "Open and update pull requests", elevated: "Pull request write submits work but never merges it." },
  { id: "issues", name: "Issues", level: "write", why: "Read tasks, comment and set labels", elevated: "Issue write is required for task lifecycle updates." },
  { id: "metadata", name: "Metadata", level: "read", maxLevel: "read", why: "Required by GitHub", elevated: "Metadata is always available as read." },
  { id: "checks", name: "Checks", level: "read", maxLevel: "read", why: "Read test results on pull requests", elevated: "Check write is not allowed." },
  { id: "workflows", name: "Workflows", level: "none", maxLevel: "none", why: "The agent must not change CI", elevated: "Workflow access would let the App alter CI." },
  { id: "administration", name: "Administration", level: "none", maxLevel: "none", why: "Repository settings stay with you", elevated: "Administration access would let the App change protection." },
  { id: "secrets", name: "Secrets", level: "none", maxLevel: "none", why: "The agent must not read repository secrets", elevated: "Secret access exposes deployment credentials." },
  { id: "actions", name: "Actions", level: "none", maxLevel: "none", why: "The agent must not change workflow runs", elevated: "Actions access can alter or cancel build work." },
] as const;

type PermissionId = typeof PERMISSIONS[number]["id"];
const minimalPermissions = (): Record<PermissionId, PermissionLevel> => Object.fromEntries(PERMISSIONS.map((item) => [item.id, item.level])) as Record<PermissionId, PermissionLevel>;

export function GithubAppPage() {
  const query = useGitHubApp();
  const push = useToast();
  const [preset, setPreset] = useState("minimal");
  const [permissions, setPermissions] = useState<Record<PermissionId, PermissionLevel>>(minimalPermissions);
  const [busy, setBusy] = useState(false);
  const [callbackCode] = useState(() => new URLSearchParams(location.search).get("code") ?? "");
  const [device, setDevice] = useState<GitHubDeviceFlowStart | null>(null);
  const app = query.data;
  const warning = PERMISSIONS.find((item) => permissions[item.id] !== item.level);
  const state = query.isPending ? "loading" : query.isError ? "error" : "ready";

  const create = async (): Promise<void> => {
    setBusy(true);
    const result = await api.startGitHubManifest("barnuri");
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", "Could not start the GitHub App manifest flow");
      return;
    }
    window.open(result.body.url, "_blank", "noopener,noreferrer");
    push("ok", "Open GitHub and confirm Create GitHub App. Real creation is not yet verified.");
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
    if (device === null) {
      return;
    }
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
    <SetupLayout screen="github" title="GitHub App" subtitle="Create the least-privileged App identity that submits work without merge authority.">
      <SetupGate state={state} label="GitHub App" message={query.error instanceof Error ? query.error.message : undefined} onRetry={() => void query.refetch()}>
        {app?.configured === false ? (
          <EmptyState title="No GitHub App configured" action={<Button variant="primary" onClick={() => void create()} disabled={busy}>{busy ? "Starting…" : "Create GitHub App"}</Button>}>
            Start the manifest flow, then confirm the App once in GitHub. Tokens stay on the orch server.
          </EmptyState>
        ) : null}
        {app?.configured === true ? (
          <div className="setup-github-grid">
            <PanelBox className="setup-permissions">
              <div className="setup-permission-head"><div><h2>Permissions</h2><p>The App can submit work, but it cannot merge or change repository settings.</p></div><Segmented label="Permission preset" value={preset} options={[{ value: "minimal", label: "Minimal (Recommended)" }, { value: "custom", label: "Custom" }]} onChange={(value) => { setPreset(value); if (value === "minimal") setPermissions(minimalPermissions()); }} /></div>
              {PERMISSIONS.map((item) => <PermissionRow key={item.id} name={item.name} value={permissions[item.id]} maxLevel={"maxLevel" in item ? item.maxLevel : undefined} why={item.why} risk={permissions[item.id] === item.level ? "ok" : permissions[item.id] === "none" ? "wa" : "er"} riskLabel={permissions[item.id] === item.level ? "minimal" : permissions[item.id] === "none" ? "reduced" : "elevated"} onChange={(level) => { if (("maxLevel" in item && level === "write") || item.id === "administration") { return; } setPreset("custom"); setPermissions((current) => ({ ...current, [item.id]: level })); }} />)}
              {warning === undefined ? null : <div className="setup-inline-warning" role="status"><strong>Permission changed.</strong> {warning.elevated}</div>}
            </PanelBox>
            <aside className="setup-github-side">
              <PanelBox className="setup-manifest"><div className="setup-panel-head"><h2>Configured App</h2><span className="mono">#{app.id}</span></div><dl className="setup-summary-list"><div><dt>Name</dt><dd>{app.name}</dd></div><div><dt>Slug</dt><dd className="mono">{app.slug}</dd></div><div><dt>User authorization</dt><dd>{app.has_user_token ? "stored on server" : "not completed"}</dd></div><div><dt>Merge permission</dt><dd>none</dd></div></dl><details><summary>Manifest preview</summary><pre>{JSON.stringify(app.manifest, null, 2)}</pre></details></PanelBox>
              <div className="setup-create">{app.has_user_token ? <span className="chip done">User authorized</span> : <><Button variant="primary" disabled={busy} onClick={() => { void (device === null ? startDevice() : completeDevice()); }}>{busy ? "Checking…" : device === null ? "Authorize GitHub user" : "Finish authorization"}</Button>{device === null ? null : <div className="setup-inline-warning" role="status"><strong>Open GitHub and enter</strong><code>{device.user_code}</code></div>}<p>The device code stays on the orch server. The browser receives only an authorization id.</p></>}<p>Real App creation needs one owner click on GitHub. This environment has not performed or verified that click.</p></div>
            </aside>
          </div>
        ) : null}
      </SetupGate>
    </SetupLayout>
  );
}
