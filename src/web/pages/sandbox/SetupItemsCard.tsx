import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button, Chip } from "../../components";
import { api } from "../../api/client";
import { useSelectedHost } from "../../api/host-store";
import { freeKeysApi, rankingApi, sandboxApi, setupItemsApi, type CredentialRun } from "../../api/sandbox";
import { credentialIdsOf } from "./not-wanted";
import { DismissAll, waitingIds } from "./DismissAll";
import { viewerOffsetMinutes } from "./use-overview";
import { SETUP_ITEMS, type SetupItem, type SetupItemState } from "../../../shared/setup-items";
import type { FreeKeyProviderId } from "../../../shared/free-key-providers";
import { SetupCard } from "./SetupCard";
import { AGENT_LOGIN, CredentialAgentBar, GetKeyButton, RunLine } from "./CredentialAgent";

const REFRESH_MS = 30_000;
const STATUS_CHIP = { ok: "done", missing: "waiting", unknown: "skipped" } as const;
const STATUS_LABEL = { ok: "OK", missing: "Missing", unknown: "Unknown" } as const;

/** The item id named by `#/sandbox/setup/items?item=<id>`. */
export function linkedItem(hash: string): string | null {
  const m = /[?&]item=([a-z0-9-]+)/.exec(hash);
  return m?.[1] ?? null;
}

/**
 * Every key, login and host prerequisite only the owner can supply, with its status, an input or a sign-in button,
 * and what it unlocks. A requirement that waits for one of these is `waiting-setup`, never "needs you".
 */
export function SetupItemsCard() {
  const host = useSelectedHost();
  const client = useQueryClient();
  const key = [`${host.id}:setup-items`];
  const query = useQuery({ queryKey: key, queryFn: async () => { const r = await setupItemsApi.list(host.id); if (r.kind !== "ok") throw new Error("setup items unavailable"); return r.body.items; }, refetchInterval: REFRESH_MS, retry: false });
  const nwKey = [`${host.id}:setup-not-wanted`];
  const nwQuery = useQuery({ queryKey: nwKey, queryFn: async () => { const r = await sandboxApi.waiting(viewerOffsetMinutes(), false, true); if (r.kind !== "ok") throw new Error("waiting unavailable"); return r.body.rows.filter((row) => row.not_wanted === true).map((row) => row.id); }, refetchInterval: REFRESH_MS, retry: false });
  const notWanted = new Set(nwQuery.data ?? []);
  const setNotWanted = async (ids: readonly string[], on: boolean): Promise<void> => {
    for (const id of ids) await sandboxApi.setNotWanted(id, on);
    await client.invalidateQueries({ queryKey: nwKey });
  };
  const byId = new Map((query.data ?? []).map((s) => [s.id, s]));
  const runsKey = [`${host.id}:setup-cred-runs`];
  const runsQuery = useQuery({ queryKey: runsKey, queryFn: async () => { const r = await setupItemsApi.runs(host.id); if (r.kind !== "ok") throw new Error("runs unavailable"); return r.body; }, refetchInterval: (q) => (q.state.data?.runs.some((r) => r.status === "running" || r.status === "needs-you") ? 2000 : REFRESH_MS), retry: false });
  const runBy = new Map((runsQuery.data?.runs ?? []).map((r) => [r.provider, r]));
  const accounts = new Set(runsQuery.data?.accounts ?? []);
  const refreshRuns = (): void => { void client.invalidateQueries({ queryKey: runsKey }); refresh(); };
  const refresh = (): void => void client.invalidateQueries({ queryKey: key });
  const linked = linkedItem(typeof window === "undefined" ? "" : window.location.hash);
  const missing = (query.data ?? []).filter((s) => s.status === "missing").length;
  return (
    <SetupCard title="Owner items" hint="Keys, logins and host prerequisites only you can supply. Work that needs one waits here as waiting-setup and resumes by itself when the card turns OK." wide aside={query.data ? <Chip status={missing ? "waiting" : "done"}>{missing ? `${missing} missing` : "All set"}</Chip> : null}>
      {query.isError ? <p role="alert">Could not read the item status on {host.name}.</p> : null}
      {runsQuery.data ? <CredentialAgentBar hostId={host.id} data={runsQuery.data} onChange={refreshRuns} /> : null}
      <DismissAll what="owner items" getIds={() => waitingIds((id) => SETUP_ITEMS.some((item) => credentialIdsOf(item.id).includes(id)))} onChange={() => void client.invalidateQueries({ queryKey: nwKey })} />
      <ul className="sbx-fk-list" aria-label="Owner items">
        {SETUP_ITEMS.map((item) => <ItemRow key={item.id} item={item} state={byId.get(item.id)} linked={linked === item.id} notWanted={credentialIdsOf(item.id).find((id) => notWanted.has(id)) !== undefined} onNotWanted={(on) => void setNotWanted(credentialIdsOf(item.id), on)} onChange={refreshRuns} hostId={host.id} run={runBy.get(item.id)} agent={runsQuery.data !== undefined && AGENT_LOGIN[item.id] !== undefined} account={accounts.has(AGENT_LOGIN[item.id] ?? "")} />)}
      </ul>
    </SetupCard>
  );
}

function ItemRow({ item, state, linked, notWanted, onNotWanted, onChange, hostId, run, agent, account }: { readonly item: SetupItem; readonly state: SetupItemState | undefined; readonly linked: boolean; readonly notWanted: boolean; readonly onNotWanted: (on: boolean) => void; readonly onChange: () => void; readonly hostId: string; readonly run?: CredentialRun | undefined; readonly agent: boolean; readonly account: boolean }) {
  const ref = useRef<HTMLLIElement | null>(null);
  useEffect(() => { if (linked) ref.current?.scrollIntoView({ block: "center" }); }, [linked]);
  const status = state?.status ?? "unknown";
  return (
    <li ref={ref} className={`sbx-fk-row sbx-cred-row${linked ? " is-linked" : ""}`} data-setup-item={item.id} data-status={status} id={`setup-item-${item.id}`}>
      <div className="sbx-fk-head">
        <strong className="sbx-fk-name">{item.name}</strong>
        <span className="sbx-fk-chips"><Chip status={STATUS_CHIP[status]}>{STATUS_LABEL[status]}</Chip>{notWanted ? <Chip status="skipped">Not wanted</Chip> : null}</span>
        <span className="sbx-fk-actions">{item.kind === "key" ? <KeyInput item={item} hostId={hostId} onSaved={onChange} /> : item.kind === "login" ? <LoginButton item={item} onDone={onChange} /> : <code>{item.command}</code>}{item.kind !== "prereq" && status !== "ok" ? <Button onClick={() => onNotWanted(!notWanted)}>{notWanted ? "Undo" : "Not wanted"}</Button> : null}{agent ? <GetKeyButton item={item} hostId={hostId} run={run} account={account} onStarted={onChange} /> : null}</span>
      </div>
      <p className="sbx-muted sbx-fk-note">Unlocks: {item.unlocks}</p>
      {state ? <p className="sbx-muted sbx-fk-note" data-testid={`setup-detail-${item.id}`}>{state.detail}</p> : null}
      {run ? <RunLine run={run} hostId={hostId} onChange={onChange} /> : null}
    </li>
  );
}

function KeyInput({ item, hostId, onSaved }: { readonly item: SetupItem; readonly hostId: string; readonly onSaved: () => void }) {
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    const key = value.trim();
    const res = item.save === "ranking-key" ? await rankingApi.saveKey(hostId, item.id, key)
      : item.save === "jules-key" ? await api.saveJulesKey(key)
      : await freeKeysApi.importKeys(hostId, { items: [{ provider: item.id as FreeKeyProviderId, key }] });
    setMsg(res.kind === "ok" ? "Saved" : "Could not save the key");
    if (res.kind === "ok") { setValue(""); onSaved(); }
  };
  return (
    <>
      <input type="password" autoComplete="off" aria-label={item.name} placeholder="Paste the key" value={value} onChange={(e) => setValue(e.target.value)} />
      <Button disabled={value.trim().length < 8} onClick={() => void save()}>Save key</Button>
      {msg ? <span role="status">{msg}</span> : null}
    </>
  );
}

function LoginButton({ item, onDone }: { readonly item: SetupItem; readonly onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [device, setDevice] = useState<{ url?: string; code?: string } | null>(null);
  const start = async (): Promise<void> => {
    setBusy(true);
    setDevice(null);
    setNote(null);
    const res = item.harness === "cline" ? await api.startHarnessLogin("cline") : item.harness === "copilot" ? await api.startCopilotLogin("login") : await api.startHarnessAction(item.harness ?? item.id, "login");
    if (res.kind !== "ok") { setBusy(false); setNote("Could not start the login Job. Check that the sandbox cluster runs."); return; }
    const id = res.body.id;
    const timer = window.setInterval(async () => {
      const read = await api.getHarnessLogin(id);
      if (read.kind !== "ok") return;
      if (read.body.device) setDevice(read.body.device);
      if (read.body.state !== "running") { window.clearInterval(timer); setBusy(false); onDone(); }
    }, 3000);
  };
  return (
    <>
      <Button disabled={busy} onClick={() => void start()}>{busy ? "Signing in…" : "Sign in"}</Button>
      {note ? <span role="status">{note}</span> : null}
      {device ? (
        <span role="status" className="device-login">
          {device.url ? <a href={device.url} target="_blank" rel="noreferrer">Open the sign-in page</a> : null}
          {device.code ? <> and enter <code aria-label="One-time code">{device.code}</code> <Button onClick={() => void navigator.clipboard?.writeText(device.code ?? "")}>Copy code</Button></> : null}
        </span>
      ) : null}
    </>
  );
}
