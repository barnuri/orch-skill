import { useEffect, useRef, useState } from "react";
import { Button, Chip } from "../../components";
import { api } from "../../api/client";
import type { CredentialEntry } from "../../../shared/credentials/credential-catalog";
import { isFreeCopilotPlan, parseCopilotStatus, type CopilotStatus } from "../../../shared/copilot/copilot-status";
import { CredentialRow } from "./CredentialRow";

const STORE_KEY = "orch.copilot-status";
const POLL_MS = 3000;

/** The device code the Copilot CLI prints (8 letters or digits with a dash) and the page to enter it on. */
export function deviceCodeOf(output: string): string | null {
  return /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(output)?.[1] ?? null;
}

function readStored(): CopilotStatus | null {
  try {
    return parseCopilotStatus(`COPILOT_STATUS ${window.localStorage.getItem(STORE_KEY) ?? ""}`);
  } catch {
    return null;
  }
}

type Action = "login" | "status" | "logout";

/** Copilot Free row: Not enabled, Sign in (device code), signed in as <login> plan <plan>, Check status, Sign out. */
export function CopilotLoginRow({ entry }: { readonly entry: CredentialEntry }) {
  const [status, setStatus] = useState<CopilotStatus | null>(readStored);
  const [running, setRunning] = useState<Action | null>(null);
  const [output, setOutput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearInterval(timer.current); }, []);

  const finish = (text: string, state: string): void => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    setRunning(null);
    const parsed = parseCopilotStatus(text);
    if (parsed !== null) {
      setStatus(parsed);
      try { window.localStorage.setItem(STORE_KEY, JSON.stringify(parsed)); } catch { /* storage off */ }
    } else if (state !== "success") {
      setError(`The login Job ended with state ${state}.`);
    }
  };

  const run = async (action: Action): Promise<void> => {
    setError(null);
    setOutput("");
    setRunning(action);
    const started = await api.startCopilotLogin(action);
    if (started.kind !== "ok") {
      setRunning(null);
      setError("Could not start the login Job. Check that the sandbox cluster runs.");
      return;
    }
    const id = started.body.id;
    timer.current = window.setInterval(async () => {
      const read = await api.getHarnessLogin(id);
      if (read.kind !== "ok") return;
      setOutput(read.body.output);
      if (read.body.state !== "running") finish(read.body.output, read.body.state);
    }, POLL_MS);
  };

  const code = running === "login" ? deviceCodeOf(output) : null;
  const signedIn = status?.signedIn === true;
  const paid = signedIn && !isFreeCopilotPlan(status);
  const chip = signedIn
    ? <Chip status={paid ? "waiting" : "done"}>{paid ? "Paid plan" : "Signed in"}</Chip>
    : <Chip status="skipped">Not enabled</Chip>;
  const actions = (
    <span className="sbx-fk-actions">
      {signedIn ? <Button disabled={running !== null} onClick={() => void run("status")}>Check status</Button> : null}
      {signedIn
        ? <Button disabled={running !== null} onClick={() => void run("logout")}>Sign out</Button>
        : <Button disabled={running !== null} onClick={() => void run("login")}>Sign in</Button>}
    </span>
  );
  const meta = (
    <div className="sbx-fk-note" data-testid="copilot-login-meta">
      {signedIn ? <p>Signed in as {status?.login ?? "unknown account"}, plan {status?.plan ?? "unknown"}.{status?.resetDate ? ` Credits reset ${status.resetDate}.` : ""}</p> : null}
      {paid ? <p role="alert">Paid plan: runs use your subscription, not free. It stays off until you turn it on in the sandbox values (workers.harnessLogins includes copilot-cli).</p> : null}
      {code !== null ? <p role="status">Open <a href="https://github.com/login/device" target="_blank" rel="noopener noreferrer">github.com/login/device</a> and enter the code <strong>{code}</strong>.</p> : null}
      {running !== null && code === null ? <p className="sbx-muted" role="status">Working: {running === "login" ? "waiting for the device code" : running}…</p> : null}
      {error !== null ? <p role="alert">{error}</p> : null}
      <p className="sbx-muted">Data policy: GitHub may train on Free-plan interaction data, so only public repositories and may-train tasks use it. Monthly AI credits: shown after Check status when GitHub reports them.</p>
    </div>
  );
  return <CredentialRow entry={entry} chips={chip} actions={actions} meta={meta} />;
}
