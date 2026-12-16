import { useState } from "react";
import { Button } from "../../components";
import { api } from "../../api/client";

/** Jules has no sign-in Job: the owner pastes the API key, the server writes harness-logins/jules (0600). */
export function JulesKeyInput() {
  const [key, setKey] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const save = async () => {
    setState("saving");
    const res = await api.saveJulesKey(key.trim());
    setState(res.kind === "ok" ? "saved" : "error");
    if (res.kind === "ok") setKey("");
  };
  return (
    <span className="sbx-fk-actions" data-testid="jules-key-input">
      <input type="password" aria-label="Jules API key" placeholder="Jules API key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
      <Button disabled={state === "saving" || key.trim().length < 8} onClick={() => void save()}>Save key</Button>
      {state === "saved" ? <span role="status">Key saved</span> : null}
      {state === "error" ? <span role="alert">Could not save the key</span> : null}
    </span>
  );
}
