import { useEffect, useRef, useState } from "react";
import { Button, Chip } from "../../components";
import { api } from "../../api/client";
import type { CredentialEntry } from "../../../shared/credentials/credential-catalog";
import { isFreeCopilotPlan, parseCopilotStatus, type CopilotStatus } from "../../../shared/copilot/copilot-status";
import { CredentialRow } from "./CredentialRow";
import { JulesKeyInput } from "./JulesKeyInput";
import { useSourceTests } from "./use-source-tests";

const COPILOT_STORE_KEY = "orch.copilot-status";
const POLL_MS = 3000;

/** The device code the Copilot CLI prints (8 letters or digits with a dash) and the page to enter it on. */
export function deviceCodeOf(output: string): string | null {
  return /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(output)?.[1] ?? null;
}

/** An opt-in external agent shown by the same row: its login Job harness, budget source id and data-policy text. */
export interface ExternalAgentRow {
  readonly harness: string;
  readonly sourceId: string;
  readonly label: string;
  readonly policy: string;
}

function readStored(storeKey: string): CopilotStatus | null {
  try {
    return parseCopilotStatus(`COPILOT_STATUS ${window.localStorage.getItem(storeKey) ?? ""}`);
  } catch {
    return null;
  }
}

/** The task test runs in a public scratch repo only (`sandbox-harness: <id>` pin, may-train). */
function TaskTestButton({ sourceId }: { readonly sourceId: string }) {
  const tests = useSourceTests(true);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button disabled={tests.busy} onClick={() => void tests.start(sourceId).then(setError)}>Run task test</Button>
      {error !== null ? <span role="alert">{error}</span> : null}
    </>
  );
}

function TaskTestResult({ sourceId }: { readonly sourceId: string }) {
  const test = useSourceTests(true).tests[sourceId];
  if (test === undefined) return null;
  return <p className="sbx-muted" data-testid="task-test-result">Task test (public scratch repo): {test.status}{test.prUrl ? ` ${test.prUrl}` : ""}{test.message ? ` ${test.message}` : ""}</p>;
}

type Action = "login" | "status" | "logout";

/** Copilot Free row: Not enabled, Sign in (device code), signed in as <login> plan <plan>, Check status, Sign out. */
export function CopilotLoginRow({ entry, agent }: { readonly entry: CredentialEntry; readonly agent?: ExternalAgentRow }) {
  const storeKey = agent === undefined ? COPILOT_STORE_KEY : `orch.${agent.harness}-status`;
  const [status, setStatus] = useState<CopilotStatus | null>(() => readStored(storeKey));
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
      try { window.localStorage.setItem(storeKey, JSON.stringify(parsed)); } catch { /* storage off */ }
    } else if (state !== "success") {
      setError(`The login Job ended with state ${state}.`);
    }
  };

  const run = async (action: Action): Promise<void> => {
    setError(null);
    setOutput("");
    setRunning(action);
    const started = agent === undefined ? await api.startCopilotLogin(action) : await api.startHarnessAction(agent.harness, action);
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
  const paid = agent === undefined && signedIn && !isFreeCopilotPlan(status);
  const chip = signedIn
    ? <Chip status={paid ? "waiting" : "done"}>{paid ? "Paid plan" : "Signed in"}</Chip>
    : <Chip status="skipped">Not enabled</Chip>;
  const actions = (
    <span className="sbx-fk-actions">
      {signedIn ? <Button disabled={running !== null} onClick={() => void run("status")}>Check status</Button> : null}
      {agent !== undefined ? <TaskTestButton sourceId={agent.sourceId} /> : null}
      {agent?.harness === "jules" ? <JulesKeyInput /> : signedIn
        ? <Button disabled={running !== null} onClick={() => void run("logout")}>Sign out</Button>
        : <Button disabled={running !== null} onClick={() => void run("login")}>Sign in</Button>}
    </span>
  );
  const meta = (
    <div className="sbx-fk-note" data-testid="copilot-login-meta">
      {signedIn ? <p>Signed in as {status?.login ?? "unknown account"}, plan {status?.plan ?? "unknown"}.{status?.resetDate ? ` Credits reset ${status.resetDate}.` : ""}{agent !== undefined ? " Credits left: shown on the Budget card when the vendor reports them." : ""}</p> : null}
      {agent !== undefined ? <TaskTestResult sourceId={agent.sourceId} /> : null}
      {paid ? <p role="alert">Paid plan: runs use your subscription, not free. It stays off until you turn it on in the sandbox values (workers.harnessLogins includes copilot-cli).</p> : null}
      {code !== null && agent !== undefined ? <p role="status">Open the sign-in URL the Job prints and enter the code <strong>{code}</strong>.</p> : null}
      {code === null && running === "login" && agent !== undefined && /https?:\/\//.test(output) ? <p role="status">Open the sign-in URL shown in the Job output below.</p> : null}
      {code !== null && agent === undefined ? <p role="status">Open <a href="https://github.com/login/device" target="_blank" rel="noopener noreferrer">github.com/login/device</a> and enter the code <strong>{code}</strong>.</p> : null}
      {running !== null && code === null ? <p className="sbx-muted" role="status">Working: {running === "login" ? "waiting for the device code" : running}…</p> : null}
      {error !== null ? <p role="alert">{error}</p> : null}
      {agent !== undefined ? <p className="sbx-muted" data-testid="agent-policy">Data policy: {agent.policy}</p> : null}
      {agent === undefined ? <p className="sbx-muted">Data policy: GitHub may train on Free-plan interaction data, so only public repositories and may-train tasks use it. Monthly AI credits: shown after Check status when GitHub reports them.</p> : null}
    </div>
  );
  return <CredentialRow entry={entry} chips={chip} actions={actions} meta={meta} />;
}
