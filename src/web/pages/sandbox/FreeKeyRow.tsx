import { suffixText, useShowKeySuffixes } from "./key-suffix";
import { useState } from "react";
import { Button, Chip, Disclosure, SecretField } from "../../components";
import type { FreeKeyItem, FreeKeyRow as Row, FreeKeys, FreeKeySaved } from "../../../shared/dto/sandbox-free-keys";
import { fmtTime } from "../../lib/format";
import type { FreeKeyProviderId } from "../../../shared/free-key-providers";
import { TASK_TEST_MODELS } from "../../../shared/task-test";
import { freeKeyGuide } from "./free-keys-catalog";
import type { BudgetSource } from "./budget-view";
import { providerTruth, truthLabel, truthStatus, wordHelp } from "./source-truth";
import type { TestState } from "./free-keys-test-state";

const STATE_CHIP: Record<Row["state"], { readonly status: string; readonly label: string }> = {
  ready: { status: "done", label: "Ready" },
  no_working_model: { status: "waiting", label: "No working model" },
  no_key: { status: "skipped", label: "No key" },
  cooling: { status: "waiting", label: "Cooling" },
  exhausted: { status: "waiting", label: "Exhausted" },
  unhealthy: { status: "waiting", label: "Unhealthy" },
  unknown: { status: "skipped", label: "Unknown" },
};

const KEY_CHIP: Record<FreeKeyItem["state"], { readonly status: string; readonly label: string }> = {
  ready: { status: "done", label: "Ready" },
  cooling: { status: "waiting", label: "Cooling" },
  invalid: { status: "error", label: "Invalid" },
  disabled: { status: "skipped", label: "Disabled" },
  unknown: { status: "skipped", label: "Unknown" },
};

const POLL_MS = 3_000;
const POLL_LIMIT = 30;

interface Props {
  readonly row: Row;
  readonly sources: readonly BudgetSource[];
  readonly save: (provider: string, input: { key: string; accountId?: string }) => Promise<FreeKeySaved | string>;
  readonly remove: (provider: string, last4: string) => Promise<FreeKeySaved | string>;
  readonly setEnabled: (provider: string, last4: string, enabled: boolean) => Promise<FreeKeySaved | string>;
  readonly refresh: () => Promise<FreeKeys | null>;
  readonly testState?: TestState;
  readonly onTest: (provider: string) => void;
  /** Starts a forced probe pass for this provider. */
  readonly onProbe: (provider: string) => Promise<void>;
  /** Starts a task test. Returns an error sentence or null. */
  readonly onTaskTest: (provider: string) => Promise<string | null>;
  /** Some provider's task test is running: one at a time. */
  readonly taskTestBusy: boolean;
}

/** The sentence under a row after a save. It names the step that failed and never holds the key. */
function outcome(result: FreeKeySaved): string {
  if (result.error !== "") return `Key file saved. ${result.error}`;
  return "Key saved. The llm-hub restarts, which takes about 20 seconds.";
}

/** One provider: logo, name, policy, state, how to get a key and a paste box that never shows the key again. */
export function FreeKeyRow({ row, sources, save, remove, setEnabled, refresh, testState, onTest, onProbe, onTaskTest, taskTestBusy }: Props) {
  const guide = freeKeyGuide(row.provider);
  const [showSuffix] = useShowKeySuffixes();
  const [key, setKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const truth = providerTruth(row, sources);
  const ready = key.trim().length >= 8 && (!row.needsAccountId || accountId.trim() !== "");

  const submit = async (): Promise<void> => {
    setBusy(true);
    setMessage("Saving…");
    const input = row.needsAccountId ? { key: key.trim(), accountId: accountId.trim() } : { key: key.trim() };
    const result = await save(row.provider, input);
    setKey("");
    if (typeof result === "string") {
      setBusy(false);
      setMessage(result);
      return;
    }
    setMessage(outcome(result));
    if (result.error === "") await settle();
    setBusy(false);
  };

  /** Removes or toggles one key, then tells the owner what happened. */
  const change = async (call: () => Promise<FreeKeySaved | string>): Promise<void> => {
    setBusy(true);
    const result = await call();
    setMessage(typeof result === "string" ? result : outcome(result));
    setBusy(false);
  };

  /** Polls the state until the restarted llm-hub reports this provider. */
  const settle = async (): Promise<void> => {
    for (let attempt = 0; attempt < POLL_LIMIT; attempt += 1) {
      await new Promise((done) => setTimeout(done, POLL_MS));
      const keys = await refresh();
      const now = keys?.rows.find((candidate) => candidate.provider === row.provider);
      if (keys?.hub === "ready" && now !== undefined && now.state !== "no_key" && now.state !== "unknown") {
        setMessage(`llm-hub reports ${STATE_CHIP[now.state].label.toLowerCase()}.`);
        return;
      }
    }
    setMessage("The llm-hub did not report this provider yet. Check again in a minute.");
  };

  const modelled = TASK_TEST_MODELS[row.provider as FreeKeyProviderId] !== undefined;
  const runTaskTest = async (): Promise<void> => {
    const error = await onTaskTest(row.provider);
    if (error !== null) setMessage(error);
  };
  const task = row.taskTest;
  const testable = !row.needsKey || row.keys.length > 0;
  const limit = truth.reason === "" ? "" : `${truth.word === "ready" ? "" : `${truth.word[0]?.toUpperCase() ?? ""}${truth.word.slice(1)}: `}${truth.reason}${truth.until === null ? "" : ` Next try ${fmtTime(new Date(truth.until).toISOString())}.`}`;

  return (
    <li className="sbx-fk-row" data-provider={row.provider}>
      <div className="sbx-fk-head">
        <span className="sbx-fk-logo"><img src={guide.logo} alt="" width={28} height={28} /></span>
        <strong className="sbx-fk-name">{row.name}</strong>
        <span className="sbx-fk-chips">
          <Chip status={row.dataPolicy === "no-train" ? "done" : "waiting"} title={row.dataPolicy === "no-train" ? "Does not train on your prompts" : "May train on your prompts"}>{row.dataPolicy}</Chip>
          <Chip status={truthStatus(truth.word)} title={wordHelp(truth.word) || truth.reason || undefined}>{truthLabel(truth, Date.now())}</Chip>
          {row.keySaved ? <Chip status="skipped">key file saved</Chip> : null}
        </span>
        {testable ? <Button disabled={testState === "running"} aria-label={`Test ${row.name}`} onClick={() => onTest(row.provider)}>{testState === "running" ? "Testing…" : "Test"}</Button> : null}
        <a className="sbx-fk-get" href={guide.keyUrl} target="_blank" rel="noopener noreferrer">{row.needsKey ? "Get a key" : "Open site"}</a>
      </div>
      {row.note === "" ? null : <p className="sbx-muted sbx-fk-note">{row.note}</p>}
      {row.verification === "unknown" && row.models_verified.length === 0 ? null : (
        <div className="sbx-fk-verify" data-testid={`fk-verify-${row.provider}`}>
          <p className="sbx-line">
            {row.verifiedCount} of {row.candidateCount} models verified{row.probing ? ", probing…" : ""}{" "}
            <Button disabled={row.probing} aria-label={`Probe ${row.name} now`} onClick={() => void onProbe(row.provider)}>Probe now</Button>
          </p>
          {row.verification === "no_working_model" && row.verificationReason !== "" ? <p className="sbx-muted sbx-fk-note">{row.verificationReason}</p> : null}
          {row.models_verified.length === 0 ? null : (
            <div className="sbx-fk-modelbox" data-testid={`fk-models-${row.provider}`}>
              <table className="sbx-fk-models">
                <thead><tr><th>Model</th><th>State</th><th>Reason</th><th>Latency</th><th>Tools</th><th>Last probe</th></tr></thead>
                <tbody>
                  {row.models_verified.map((model) => (
                    <tr key={model.model} title={model.detail === "" ? undefined : model.detail}>
                      <td><code>{model.model}</code></td>
                      <td>{model.state === "unprobed" ? "unprobed" : model.state === "works" && model.standing !== "unusable" ? "verified" : "unusable"} ({model.state.replace("_", " ")})</td>
                      <td>{model.detail === "" ? "n/a" : model.detail}</td>
                      <td>{model.latencyMs === null ? "n/a" : `${Math.round(model.latencyMs)} ms`}</td>
                      <td>{model.tools === null ? "n/a" : model.tools ? "yes" : "no"}</td>
                      <td>{model.probedAtMs === null ? "never" : fmtTime(new Date(model.probedAtMs).toISOString())}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <p className="sbx-muted sbx-fk-quota" data-testid={`fk-quota-${row.provider}`}>Quota: {guide.limits}{limit === "" ? "" : ` ${limit}`}</p>
      {testState === undefined || testState === "running" ? null : <p className={`sbx-line sbx-fk-test ${testState.ok ? "ok" : "error"}`} role="status" data-testid={`fk-test-${row.provider}`}>{testState.ok ? `Answered${testState.latencyMs === null ? "" : ` in ${Math.round(testState.latencyMs)} ms`}. ${testState.message === "Answered." ? "" : testState.message}`.trim() : testState.message}</p>}
      <p className="sbx-muted sbx-fk-task" data-testid={`fk-task-${row.provider}`}>
        Task test: {task === null || task === undefined ? "not run" : task.status === "running" ? `running on ${task.model}…` : task.status === "pr_opened" ? <>PR opened on {task.model} in {task.seconds ?? "?"} s, {fmtTime(task.at)} (<a href={task.prUrl ?? "#"} target="_blank" rel="noopener noreferrer">PR</a>)</> : `${task.status} on ${task.model}, ${fmtTime(task.at)}: ${task.message}`}{" "}
        {modelled && testable ? <Button disabled={taskTestBusy} aria-label={`Run task test for ${row.name}`} onClick={() => void runTaskTest()}>Run task test</Button> : null}
      </p>
      <Disclosure label={row.needsKey ? "How to get a key" : "Why no key is needed"}>
        <ol className="sbx-steps">{guide.steps.map((step) => <li key={step}>{step}</li>)}</ol>
        <p className="sbx-muted">Card: {guide.card}. Phone: {guide.phone}.</p>
      </Disclosure>
      {row.keys.length === 0 ? null : (
        <ul className="sbx-fk-keys" aria-label={`${row.name} keys`}>
          {row.keys.map((item) => {
            const keyChip = KEY_CHIP[item.state];
            return (
              <li key={item.last4} className="sbx-fk-key" data-last4={item.last4}>
                <code>…{suffixText(item.last4, showSuffix)}</code>
                {item.enabled && item.state === "ready" && (truth.word === "cooling" || truth.word === "quarantined") ? <Chip status={truthStatus(truth.word)}>{truthLabel(truth, Date.now())}</Chip> : <Chip status={keyChip.status}>{item.state === "cooling" && item.coolingSeconds !== null ? `Cooling ${item.coolingSeconds}s` : keyChip.label}</Chip>}
                <Button disabled={busy} onClick={() => void change(() => setEnabled(row.provider, item.last4, !item.enabled))}>{item.enabled ? "Disable" : "Enable"}</Button>
                <Button disabled={busy} onClick={() => void change(() => remove(row.provider, item.last4))}>Remove</Button>
              </li>
            );
          })}
        </ul>
      )}
      {!row.needsKey ? <p className="sbx-muted sbx-fk-note">No key needed. The free models work as they are.</p> : (
        <div className="sbx-fk-paste">
          {row.needsAccountId ? (
            <div className="secret-field">
              <label className="secret-field-label" htmlFor={`fk-account-${row.provider}`}>Account ID</label>
              <div className="secret-field-control"><input id={`fk-account-${row.provider}`} value={accountId} autoComplete="off" spellCheck={false} placeholder="32-character account id" onChange={(event) => setAccountId(event.target.value)} /></div>
            </div>
          ) : null}
          <SecretField id={`fk-key-${row.provider}`} label={`${row.name} API key`} value={key} placeholder="Paste the key" onChange={setKey} />
          <div className="sbx-fk-actions">
            <Button variant="primary" disabled={busy || !ready} onClick={() => void submit()}>{busy ? "Saving…" : row.keys.length > 0 ? "Add key" : "Save key"}</Button>
          </div>
        </div>
      )}
      {message === "" ? null : <p className="sbx-line" role="status" data-testid={`fk-message-${row.provider}`}>{message}</p>}
    </li>
  );
}
