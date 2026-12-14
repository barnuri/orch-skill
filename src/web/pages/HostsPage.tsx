import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { HostRegistration, HostTestResult } from "../../shared/types/hosts";
import { hostsApi, LOCAL_HOST, selectHost } from "../api/hosts";
import { useSelectedHost } from "../api/host-store";
import { dropEtags, queryClient } from "../api/queries";
import { Button } from "../components/Button";
import { useConfirm } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { PageHead } from "../components/PageHead";
import { PageLoader } from "../components/Skeleton";
import { SecretField, type SecretTestResult } from "../components/SecretField";
import { useToast } from "../components/Toast";
import "./pages.css";
import "./hosts.css";

const PRIVATE_HOST_PATTERN = /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i;

interface HostForm {
  name: string;
  address: string;
  token: string;
  allowLan: boolean;
}

const EMPTY_FORM: HostForm = { name: "", address: "", token: "", allowLan: false };

function hostId(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "host";
}

function hostUrl(address: string): string {
  const trimmed = address.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function isLanAddress(address: string): boolean {
  return PRIVATE_HOST_PATTERN.test(address.trim().replace(/^https?:\/\//i, ""));
}

function HostStatus({ result }: { result: HostTestResult | undefined }) {
  if (result === undefined) {
    return <span className="host-status is-unknown"><span className="dot" aria-hidden="true" />Not tested</span>;
  }
  return <span className={`host-status is-${result.status}`}><span className="dot" aria-hidden="true" />{result.status === "ok" ? "Online" : "Unavailable"}</span>;
}

export function HostsPage() {
  const selected = useSelectedHost();
  const confirm = useConfirm();
  const toast = useToast();
  const query = useQuery({ queryKey: ["hosts"], queryFn: () => hostsApi.list(), refetchInterval: 30_000 });
  const [form, setForm] = useState<HostForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, HostTestResult>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [secretResult, setSecretResult] = useState<SecretTestResult>({ status: "idle" });
  const lan = isLanAddress(form.address);

  const refresh = (): Promise<void> => query.refetch().then(() => undefined);
  const testHost = async (host: HostRegistration): Promise<void> => {
    setTesting(host.id);
    try {
      const result = await hostsApi.test(host.id);
      setTests((current) => ({ ...current, [host.id]: result }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Host test failed.";
      setTests((current) => ({ ...current, [host.id]: { id: host.id, status: "error", http_status: null, latency_ms: 0, remote_version: null, message } }));
    } finally {
      setTesting(null);
    }
  };
  const testBeforeSave = (): void => {
    if (form.name.trim() === "" || form.address.trim() === "" || form.token.trim() === "") {
      setSecretResult({ status: "error", message: "Name the host, enter its address and token, then add it before testing." });
      return;
    }
    setSecretResult({ status: "idle", message: "Add the host first. Its Test button will probe the saved server-side token." });
  };
  const save = async (): Promise<void> => {
    setFormError(null);
    if (lan && !form.allowLan) {
      setFormError("This is a LAN address. Enable the explicit LAN access confirmation before adding it.");
      return;
    }
    setSaving(true);
    try {
      const id = hostId(form.name);
      await hostsApi.add({ id, name: form.name.trim(), url: hostUrl(form.address), token: form.token, allow_lan: form.allowLan });
      setForm(EMPTY_FORM);
      setSecretResult({ status: "idle" });
      await refresh();
      toast("ok", "Host saved.");
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Host could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (host: HostRegistration): Promise<void> => {
    if (!await confirm({ title: `Remove ${host.name}?`, body: `This removes ${host.name} from this dashboard and deletes its saved token.`, confirmLabel: "Remove host", danger: true })) {
      return;
    }
    try {
      await hostsApi.remove(host.id);
      if (selected.id === host.id) {
        selectHost(LOCAL_HOST);
        dropEtags();
        void queryClient.clear();
      }
      await refresh();
      toast("ok", "Host removed.");
    } catch (error) {
      toast("error", error instanceof Error ? error.message : "Host could not be removed.");
    }
  };

  return (
    <div className="hosts-page page">
      <PageHead title="Hosts" subtitle="Run the dashboard against this PC or a registered orch server." />
      <div className="hosts-layout">
        <section className="hosts-ledger" aria-labelledby="registered-hosts-title">
          <div className="section-heading"><h2 id="registered-hosts-title">Registered hosts</h2><span className="mono">{query.data?.items.length ?? 0} remote</span></div>
          {query.isPending ? <PageLoader label="Loading hosts…" onRetry={() => void query.refetch()} /> : null}
          {query.isError ? <div className="page-error" role="alert"><h2>Hosts could not be loaded</h2><p>Check that this orch server is running, then try again.</p><Button onClick={() => void query.refetch()}>Retry</Button></div> : null}
          {!query.isPending && !query.isError && query.data.items.length === 0 ? <EmptyState title="No remote hosts yet">Add a Tailscale host below. This PC remains available in the host switcher.</EmptyState> : null}
          {!query.isPending && !query.isError ? query.data.items.map((host) => {
            const result = tests[host.id];
            return <div className="host-row" key={host.id}>
              <div className="host-row-main"><div className="host-name"><HostStatus result={result} /><strong>{host.name}</strong>{selected.id === host.id ? <span className="current-host">Viewing</span> : null}</div>{host.builtin === true ? <span className="host-builtin">Built in, {host.label}</span> : null}<code>{host.url}</code></div>
              <div className="host-metric"><span>Latency</span><strong>{result === undefined ? "—" : `${result.latency_ms} ms`}</strong></div>
              <div className="host-metric"><span>Version</span><strong>{result?.remote_version ?? "—"}</strong></div>
              <div className="host-row-actions"><Button disabled={testing === host.id} onClick={() => void testHost(host)}>{testing === host.id ? "Testing…" : "Test"}</Button>{host.builtin === true ? null : <Button onClick={() => void remove(host)}>Remove</Button>}</div>
              {result?.status === "error" ? <p className="host-row-error" role="alert">{result.message}</p> : null}
            </div>;
          }) : null}
        </section>
        <section className="host-add-panel" aria-labelledby="add-host-title">
          <div className="section-heading"><h2 id="add-host-title">Add host</h2><span className="muted">Token stays on this server</span></div>
          <label className="field"><span>Name</span><input value={form.name} placeholder="Windows workstation" onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} /></label>
          <label className="field"><span>Tailscale name or IP</span><input value={form.address} placeholder="win-pc.tailnet.ts.net:6724" spellCheck={false} onChange={(event) => setForm((current) => ({ ...current, address: event.target.value }))} /></label>
          {lan ? <div className="lan-warning" role="alert"><strong>LAN address detected</strong><p>This host is on a private LAN. Orch blocks LAN targets unless you explicitly allow this registration.</p><label><input type="checkbox" checked={form.allowLan} onChange={(event) => setForm((current) => ({ ...current, allowLan: event.target.checked }))} /><span>Allow this specific LAN address</span></label></div> : null}
          <SecretField id="host-token" label="Bearer token" value={form.token} placeholder="Paste the remote orch token" testResult={secretResult} onChange={(token) => { setForm((current) => ({ ...current, token })); setSecretResult({ status: "idle" }); }} onTest={() => void testBeforeSave()} />
          {formError === null ? null : <p className="form-error" role="alert">{formError}</p>}
          <div className="host-form-actions"><Button variant="primary" disabled={saving || form.name.trim() === "" || form.address.trim() === "" || form.token.trim() === ""} onClick={() => void save()}>{saving ? "Saving…" : "Add host"}</Button></div>
          <p className="host-security-note">The token is sent once to this orch server, saved in a 0600 file, and never returned to the browser.</p>
        </section>
      </div>
    </div>
  );
}
