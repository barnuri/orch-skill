import type { ReactNode } from "react";
import { Button, EmptyState } from "../../components";
import { PageLoader } from "../../components/Skeleton";

export type SetupLoadState = "loading" | "error" | "empty" | "ready";

interface SetupGateProps {
  readonly state: SetupLoadState;
  readonly label: string;
  readonly message?: string;
  readonly onRetry?: () => void;
  readonly children: ReactNode;
}

/** One place for the loading, slow (8 s), error and empty states of a setup screen. */
export function SetupGate({ state, label, message, onRetry, children }: SetupGateProps) {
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
