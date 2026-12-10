import { useState } from "react";
import { Button } from "./Button";
import "./SecretField.css";

export type SecretTestStatus = "idle" | "testing" | "ok" | "error";

export interface SecretTestResult {
  status: SecretTestStatus;
  message?: string;
}

interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  testResult?: SecretTestResult;
  onChange: (value: string) => void;
  onTest?: () => void;
}

export function SecretField({ id, label, value, placeholder, testResult = { status: "idle" }, onChange, onTest }: SecretFieldProps) {
  const [revealed, setRevealed] = useState(false);
  const testing = testResult.status === "testing";
  return (
    <div className="secret-field">
      <label className="secret-field-label" htmlFor={id}>{label}</label>
      <div className="secret-field-control">
        <input id={id} type={revealed ? "text" : "password"} value={value} placeholder={placeholder} autoComplete="new-password" spellCheck={false} onChange={(event) => onChange(event.target.value)} />
        <Button className="secret-field-reveal" aria-pressed={revealed} aria-label={revealed ? `Hide ${label}` : `Reveal ${label}`} onClick={() => setRevealed((current) => !current)}>{revealed ? "Hide" : "Reveal"}</Button>
        {onTest === undefined ? null : <Button variant="primary" disabled={testing || value.length === 0} onClick={onTest}>{testing ? "Testing…" : "Test"}</Button>}
      </div>
      {testResult.message === undefined ? null : <div className={`secret-field-result is-${testResult.status}`} role={testResult.status === "error" ? "alert" : "status"}>{testResult.message}</div>}
    </div>
  );
}
