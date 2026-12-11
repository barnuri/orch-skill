import { useEffect, useState } from "react";
import { Button, Chip, DeviceCodeModal, EmptyState, HarnessMark, PanelBox } from "../../components";
import { api } from "../../api/client";
import { useHarnesses } from "../../api/queries";
import { describeFailure, type NonOk } from "../../api/result";
import type { HarnessStatus, HarnessLoginStatus } from "../../../shared/types/harness-status";
import { SandboxGate } from "./SandboxGate";
import { SandboxLayout } from "./SandboxLayout";

const LOGIN_POLL_MS = 2_000;

function harnessIsReady(harness: HarnessStatus): boolean {
  return harness.available && harness.enabled;
}

export function HarnessesSandboxPage() {
  const query = useHarnesses();
  const [loginId, setLoginId] = useState<string | null>(null);
  const [loginHarness, setLoginHarness] = useState<string | null>(null);
  const [login, setLogin] = useState<HarnessLoginStatus | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const harnesses = query.data?.harnesses ?? [];
  const ready = harnesses.filter(harnessIsReady).length;

  useEffect(() => {
    if (loginId === null) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void api.getHarnessLogin(loginId).then((result) => {
        if (result.kind !== "ok") {
          setLoginError(describeFailure(result as NonOk, "Could not read the login job"));
          return;
        }
        setLogin(result.body);
        setLoginError(result.body.error ?? null);
      });
    }, LOGIN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [loginId]);

  const startLogin = (harness: string): void => {
    setLoginHarness(harness);
    setLoginError(null);
    setLogin(null);
    void api.startHarnessLogin(harness).then((result) => {
      if (result.kind !== "ok") {
        setLoginError(describeFailure(result as NonOk, "Could not start the login job"));
        return;
      }
      setLoginId(result.body.id);
      setLogin(result.body);
    });
  };

  const closeLogin = (): void => {
    const id = loginId;
    setLoginId(null);
    setLoginHarness(null);
    if (id !== null && login?.state === "running") {
      void api.stopHarnessLogin(id);
    }
  };

  const state = query.isPending ? "loading" : query.isError ? "error" : harnesses.length === 0 ? "empty" : "ready";
  return (
    <SandboxLayout screen="harnesses" title="Harnesses" subtitle={query.data === undefined ? "Reading installed harnesses from the orch server." : `${ready} of ${harnesses.length} harnesses can run now.`}>
      <SandboxGate state={state} label="harnesses" message={query.error instanceof Error ? query.error.message : "The server found no harness binaries."} onRetry={() => void query.refetch()}>
        <PanelBox className="sandbox-harness-ledger">
          <div className="sandbox-panel-head"><h2>Installed harnesses</h2><span>{harnesses.length} detected</span></div>
          {harnesses.map((harness) => {
            const readyNow = harnessIsReady(harness);
            return (
              <article className={`sandbox-harness-row is-${readyNow ? "ready" : "attention"}`} key={harness.id}>
                <div className="sandbox-harness-name"><span><HarnessMark id={harness.id} size={22} /></span><div><strong className="mono">{harness.id}</strong><small className="mono">{harness.binary ?? "no binary"}</small></div></div>
                <span className="sandbox-harness-route">{harness.description}</span>
                <span className="sandbox-harness-login">{harness.reason}</span>
                <Chip status={readyNow ? "done" : "waiting"}>{readyNow ? "ready" : "needs attention"}</Chip>
                <Button onClick={() => startLogin(harness.id)}>{readyNow ? "Check login" : "Log in"}</Button>
              </article>
            );
          })}
        </PanelBox>
      </SandboxGate>
      {loginHarness === null ? null : <DeviceCodeModal title={`Log in to ${loginHarness}`} code="" verificationUrl="" log={loginError ?? login?.output ?? `Starting ${loginHarness} login…`} liveLabel={login?.state ?? "starting"} onClose={closeLogin} />}
    </SandboxLayout>
  );
}
