import { useState } from "react";
import { Button, EmptyState } from "../../components";
import type { SandboxSession } from "../../../shared/dto/sandbox-chat";
import { describeFailure } from "../../api/result";
import { chatSessionsApi } from "../../api/sandbox-chat";
import { RepoPicker } from "./RepoPicker";
import type { SandboxRepo } from "./use-sandbox-repos";

interface Props {
  readonly repos: readonly SandboxRepo[];
  readonly onCreated: (session: SandboxSession) => void;
}

/** Start a session: choose the repositories it reads. The first message is sent from the session view. */
export function NewSession({ repos, onCreated }: Props) {
  const first = repos[0]?.full_name;
  const [value, setValue] = useState<string[]>(first === undefined ? [] : [first]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const start = async (): Promise<void> => {
    if (value.length === 0 || busy) return;
    setBusy(true);
    setError("");
    const result = await chatSessionsApi.create(value);
    setBusy(false);
    if (result.kind === "ok") onCreated(result.body);
    else setError(describeFailure(result, "Could not start the chat"));
  };

  return (
    <div className="sbc-new">
      <EmptyState title="Ask about your code">The agent reads the selected repositories and cannot change them. When you know what to change, create a task from the chat.</EmptyState>
      <RepoPicker repos={repos} value={value} onChange={setValue} disabled={busy} />
      {error === "" ? null : <div className="page-error" role="alert"><p>{error}</p></div>}
      <Button variant="primary" disabled={busy || value.length === 0} onClick={() => { void start(); }}>{busy ? "Starting…" : "Start chat"}</Button>
    </div>
  );
}
