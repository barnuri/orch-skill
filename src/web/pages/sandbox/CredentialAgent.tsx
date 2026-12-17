import { Checkbox } from "../../components/Checkbox";
import { useState } from "react";
import { Button, Chip } from "../../components";
import { setupItemsApi, type CredentialRun, type CredentialRuns } from "../../api/sandbox";
import type { SetupItem } from "../../../shared/setup-items";

/** The stored login account each agent recipe signs in with (agent-sandbox recipes.ts). */
export const AGENT_LOGIN: Readonly<Record<string, string>> = {
  openrouter: "github", zai: "google", nvidia: "google", "artificial-analysis": "google", jules: "google",
  kiro: "github", devin: "github", cursor: "github", copilot: "github", cline: "github",
};
const ACCOUNT_NAME: Readonly<Record<string, string>> = { github: "GitHub", google: "Gmail" };
const RUN_CHIP = { running: "running", "needs-you": "waiting", done: "done", failed: "failed" } as const;
const RUN_LABEL = { running: "Agent running", "needs-you": "Needs you", done: "Agent done", failed: "Agent failed" } as const;

/** Auto mode and the stored logins. The vault itself is set on the PC shell; this bar shows ids only. */
export function CredentialAgentBar({ hostId, data, onChange }: { readonly hostId: string; readonly data: CredentialRuns; readonly onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const call = async (body: { enabled?: boolean; run?: boolean }): Promise<void> => { setBusy(true); await setupItemsApi.auto(hostId, body); setBusy(false); onChange(); };
  const stored = ["github", "google"].map((a) => `${ACCOUNT_NAME[a]} ${data.accounts.includes(a) ? "stored" : "not stored"}`).join(", ");
  return (
    <div className="sbx-cred-agent" data-testid="cred-agent-bar">
      <span className="sbx-muted">Credential agent: {stored}.</span>
      <Checkbox label="Auto: get missing keys" checked={data.auto} disabled={busy} onChange={(enabled) => void call({ enabled })} />
      <Button disabled={busy} onClick={() => void call({ run: true })}>Get missing keys now</Button>
    </div>
  );
}

export function GetKeyButton({ item, hostId, run, account, onStarted }: { readonly item: SetupItem; readonly hostId: string; readonly run: CredentialRun | undefined; readonly account: boolean; readonly onStarted: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const active = run?.status === "running" || run?.status === "needs-you";
  const start = async (): Promise<void> => {
    setMsg(null);
    const res = await setupItemsApi.getKey(hostId, item.id);
    if (res.kind !== "ok") setMsg("Could not start the agent");
    onStarted();
  };
  const label = item.kind === "login" ? "Sign in with agent" : "Get key";
  return (
    <>
      <Button disabled={active} title={account ? `Signs in with the stored ${ACCOUNT_NAME[AGENT_LOGIN[item.id] ?? ""] ?? ""} account in a browser on the PC.` : "No login account stored: the agent pauses and you sign in by hand in the PC browser."} onClick={() => void start()}>{label}</Button>
      {msg ? <span role="status">{msg}</span> : null}
    </>
  );
}

/** The run status, and when it pauses: the prompt with an input box or a Continue button. */
export function RunLine({ run, hostId, onChange }: { readonly run: CredentialRun; readonly hostId: string; readonly onChange: () => void }) {
  const [value, setValue] = useState("");
  const [sent, setSent] = useState(false);
  const send = async (v: string): Promise<void> => { setSent(true); await setupItemsApi.answer(hostId, run.id, v); setValue(""); setSent(false); onChange(); };
  return (
    <div className={`sbx-cred-run is-${run.status}`} data-testid={`cred-run-${run.provider}`} data-run-status={run.status}>
      <Chip status={RUN_CHIP[run.status]}>{RUN_LABEL[run.status]}</Chip>
      <span className="sbx-muted">{run.status === "failed" ? run.error ?? run.step : run.status === "done" ? (run.saved ? "Saved to the card." : "Signed in.") : run.step}</span>
      {run.status === "needs-you" && run.need ? (
        <div className="sbx-cred-need" role="group" aria-label="Needs you">
          <p>{run.need.prompt}</p>
          {run.need.input ? (
            <>
              <input type="password" autoComplete="one-time-code" inputMode="text" aria-label={`${run.need.kind} code`} placeholder="Code" value={value} onChange={(e) => setValue(e.target.value)} />
              <Button disabled={sent || value.trim() === ""} onClick={() => void send(value.trim())}>Submit</Button>
            </>
          ) : null}
          <Button disabled={sent} onClick={() => void send("")}>{run.need.input ? "I did it in the browser" : "Continue"}</Button>
        </div>
      ) : null}
    </div>
  );
}
