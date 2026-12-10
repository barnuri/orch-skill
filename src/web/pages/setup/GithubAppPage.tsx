import { useMemo, useState } from "react";
import { Button, PanelBox, PermissionRow, Segmented } from "../../components";
import type { PermissionLevel } from "../../components/PermissionRow";
import { SetupLayout } from "./SetupLayout";

const PERMISSIONS = [
  { id: "contents", name: "Contents", level: "write", why: "Push the agent branch", elevated: "Changing contents outside write is not supported." },
  { id: "pull_requests", name: "Pull requests", level: "write", why: "Open and update pull requests", elevated: "PR write is required to submit work." },
  { id: "issues", name: "Issues", level: "write", why: "Read tasks, comment and set labels", elevated: "Issue write is required for task lifecycle updates." },
  { id: "metadata", name: "Metadata", level: "read", why: "Required by GitHub", elevated: "Metadata is always available as read." },
  { id: "checks", name: "Checks", level: "read", why: "Read test results on pull requests", elevated: "Check write lets the App alter status reporting." },
  { id: "workflows", name: "Workflows", level: "none", why: "The agent must not change CI", elevated: "Workflow access would let the App alter CI." },
  { id: "administration", name: "Administration", level: "none", why: "Repository settings stay with you", elevated: "Administration access would let the App change protection." },
  { id: "secrets", name: "Secrets", level: "none", why: "The agent must not read or change repository secrets", elevated: "Secret access exposes deployment credentials." },
  { id: "actions", name: "Actions", level: "none", why: "The agent must not change workflow runs", elevated: "Actions access can alter or cancel build work." },
] as const;

type PermissionId = typeof PERMISSIONS[number]["id"];

export function GithubAppPage() {
  const [preset, setPreset] = useState("minimal");
  const [permissions, setPermissions] = useState<Record<PermissionId, PermissionLevel>>(() => Object.fromEntries(PERMISSIONS.map((item) => [item.id, item.level])) as Record<PermissionId, PermissionLevel>);
  const [created, setCreated] = useState(false);
  const manifest = useMemo(() => ({ name: "orch-agent", url: "http://127.0.0.1:6724", hook_attributes: { active: false }, public: false, default_permissions: Object.fromEntries(PERMISSIONS.map((item) => [item.id, permissions[item.id]])) }), [permissions]);
  const warning = PERMISSIONS.find((item) => permissions[item.id] !== item.level);
  return (
    <SetupLayout screen="github" title="GitHub App" subtitle="Create the least-privileged App identity that submits work without merge authority.">
      <div className="setup-github-grid">
        <PanelBox className="setup-permissions">
          <div className="setup-permission-head"><div><h2>Permissions</h2><p>The App can open work, but it cannot merge or change repository settings.</p></div><Segmented label="Permission preset" value={preset} options={[{ value: "minimal", label: "Minimal (Recommended)" }, { value: "custom", label: "Custom" }]} onChange={(value) => { setPreset(value); if (value === "minimal") setPermissions(Object.fromEntries(PERMISSIONS.map((item) => [item.id, item.level])) as Record<PermissionId, PermissionLevel>); }} /></div>
          {PERMISSIONS.map((item) => <PermissionRow key={item.id} name={item.name} value={permissions[item.id]} why={item.why} risk={permissions[item.id] === item.level ? "ok" : permissions[item.id] === "none" ? "wa" : "er"} riskLabel={permissions[item.id] === item.level ? "minimal" : permissions[item.id] === "none" ? "reduced" : "elevated"} onChange={(level) => { setPreset("custom"); setPermissions((current) => ({ ...current, [item.id]: level })); }} />)}
          {warning === undefined ? null : <div className="setup-inline-warning" role="status"><strong>Permission changed.</strong> {warning.elevated}</div>}
        </PanelBox>
        <aside className="setup-github-side">
          <PanelBox className="setup-manifest"><div className="setup-panel-head"><h2>Manifest preview</h2><span>generated</span></div><pre>{JSON.stringify(manifest, null, 2)}</pre></PanelBox>
          <div className="setup-create"><Button variant="primary" onClick={() => setCreated(true)}>Create on GitHub</Button><p>GitHub opens the manifest flow. Orch stores the returned private key and webhook secret in the Kubernetes Secret volume.</p></div>
          {created ? <PanelBox className="setup-result-card"><span className="setup-result-check" aria-hidden="true">✓</span><div><span>App created</span><strong className="mono">orch-agent · 123456</strong><small className="mono">key fingerprint: 5f:38:2a:91:cd:04</small></div></PanelBox> : null}
        </aside>
      </div>
    </SetupLayout>
  );
}
