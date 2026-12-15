import type { ReactNode } from "react";
import { Button, EmptyState } from "../../components";
import { useSandboxReconnecting } from "../../shell/SandboxReconnect";
import { PageLoader } from "../../components/Skeleton";

export type SandboxLoadState = "loading" | "error" | "empty" | "ready";

interface SandboxGateProps {
  readonly state: SandboxLoadState;
  readonly label: string;
  readonly message?: string;
  readonly onRetry?: () => void;
  readonly children: ReactNode;
}

/** One place for the loading, slow (8 s), error and empty states of a sandbox screen. */
export function SandboxGate({ state, label, message, onRetry, children }: SandboxGateProps) {
  const reconnecting = useSandboxReconnecting();
  if (reconnecting && (state === "error" || state === "loading")) return <p className="hint" role="status">Waiting for the sandbox…</p>;
  if (state === "loading") {
    return <PageLoader label={`Loading ${label}…`} {...(onRetry === undefined ? {} : { onRetry })} />;
  }
  if (state === "error") {
    return (
      <div className="page-error" role="alert">
        <h2>{label} failed to load</h2>
        <p className="muted">{message ?? "The request failed."}</p>
        {onRetry === undefined ? null : <Button onClick={onRetry}>Retry</Button>}
      </div>
    );
  }
  if (state === "empty") {
    return <EmptyState title={`No ${label} yet`}>{message ?? "Nothing to show here yet."}</EmptyState>;
  }
  return <>{children}</>;
}
