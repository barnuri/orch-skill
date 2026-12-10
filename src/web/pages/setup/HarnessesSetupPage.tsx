import { useState } from "react";
import { Button, Chip, DeviceCodeModal, HarnessMark, PanelBox } from "../../components";
import { SetupLayout } from "./SetupLayout";

interface LoginState { readonly id: string; readonly code: string; readonly log: string }

const HARNESSES = [
  { id: "opencode", version: "1.0.184", state: "ready", login: "not required", route: "native + llm-hub" },
  { id: "copilot", version: "0.0.397", state: "ready", login: "barnuri", route: "native" },
  { id: "codex", version: "0.92.0", state: "attention", login: "login needed", route: "llm-hub" },
  { id: "kilo", version: "2.8.1", state: "ready", login: "sandbox-bot", route: "native + llm-hub" },
  { id: "cline", version: "3.28.0", state: "ready", login: "not required", route: "llm-hub" },
  { id: "aider", version: "0.86.1", state: "ready", login: "not required", route: "llm-hub" },
  { id: "antigravity", version: "0.4.2", state: "attention", login: "login needed", route: "native" },
] as const;

export function HarnessesSetupPage() {
  const [login, setLogin] = useState<LoginState | null>(null);
  const ready = HARNESSES.filter((harness) => harness.state === "ready").length;
  return (
    <SetupLayout screen="harnesses" title="Harnesses" subtitle={`${ready} of ${HARNESSES.length} harnesses can run now. Login persists per harness in the worker volume.`}>
      <PanelBox className="setup-harness-ledger">
        <div className="setup-panel-head"><h2>Installed harnesses</h2><span>{HARNESSES.length} detected</span></div>
        {HARNESSES.map((harness) => (
          <article className={`setup-harness-row is-${harness.state}`} key={harness.id}>
            <div className="setup-harness-name"><span><HarnessMark id={harness.id} size={22} /></span><div><strong className="mono">{harness.id}</strong><small className="mono">v{harness.version}</small></div></div>
            <span className="setup-harness-route">{harness.route}</span>
            <span className="setup-harness-login">{harness.login}</span>
            <Chip status={harness.state === "ready" ? "done" : "waiting"}>{harness.state === "ready" ? "ready" : "needs login"}</Chip>
            <Button onClick={() => setLogin({ id: harness.id, code: "ABCD-4821", log: `Starting ${harness.id} login…\nOpen the verification link and enter the code.\n` })}>{harness.state === "ready" ? "Check login" : "Log in"}</Button>
          </article>
        ))}
      </PanelBox>
      {login === null ? null : <DeviceCodeModal title={`Log in to ${login.id}`} code={login.code} verificationUrl="https://github.com/login/device" log={login.log} onClose={() => setLogin(null)} />}
    </SetupLayout>
  );
}
