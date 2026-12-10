import { useEffect, useRef } from "react";
import { AnsiLog } from "./AnsiLog";
import { Button } from "./Button";
import "./DeviceCodeModal.css";

interface DeviceCodeModalProps {
  title: string;
  code: string;
  verificationUrl: string;
  log: string;
  onClose: () => void;
  liveLabel?: string;
}

export function DeviceCodeModal({ title, code, verificationUrl, log, onClose, liveLabel = "Waiting for login" }: DeviceCodeModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node !== null && !node.open) {
      node.showModal();
    }
  }, []);
  return (
    <dialog ref={dialog} className="device-code-modal" aria-labelledby="device-code-title" onClose={onClose}>
      <header className="device-code-head">
        <div><span className="device-code-live">{liveLabel}</span><h2 id="device-code-title">{title}</h2></div>
        <Button onClick={() => dialog.current?.close()} aria-label={`Close ${title}`}>Close</Button>
      </header>
      <div className="device-code-body">
        <section className="device-code-step" aria-label="Login code">
          <span className="device-code-step-label">1. Open this link</span>
          <a href={verificationUrl} target="_blank" rel="noreferrer">{verificationUrl}</a>
        </section>
        <section className="device-code-step" aria-label="Device code">
          <span className="device-code-step-label">2. Enter this code</span>
          <code className="device-code-value">{code}</code>
        </section>
        <section className="device-code-output" aria-label="Login output" aria-live="polite">
          <pre><AnsiLog text={log || "Starting login…"} /></pre>
        </section>
      </div>
    </dialog>
  );
}
