import { sandboxErrorText } from "./sandbox-error";
import { useEffect, type ReactNode } from "react";
import { useStatusSources } from "../../api/queries";
import { isDispatcherSourceId } from "../../../shared/sandbox";
import { PageLoader } from "../../components/Skeleton";
import { Button } from "../../components";

export type InstalledState = "loading" | "error" | "installed" | "absent";

/** `installed` means an agent-sandbox dispatcher is registered as a status source. */
export function useSandboxInstalled(): { readonly state: InstalledState; readonly message: string; readonly refetch: () => void } {
  const sources = useStatusSources();
  const refetch = (): void => {
    void sources.refetch();
  };
  if (sources.isPending) return { state: "loading", message: "", refetch };
  if (sources.isError) return { state: "error", message: sandboxErrorText(sources.error.message), refetch };
  const found = sources.data.items.some((item) => isDispatcherSourceId(item.id));
  return { state: found ? "installed" : "absent", message: "", refetch };
}

/** Shows its children only when agent-sandbox is installed. Otherwise it sends the user to the Setup page. */
export function SandboxInstalledGate({ children }: { readonly children: ReactNode }) {
  const installed = useSandboxInstalled();
  useEffect(() => {
    if (installed.state === "absent") location.replace("#/sandbox/setup");
  }, [installed.state]);
  if (installed.state === "loading") return <PageLoader label="Checking for agent-sandbox…" onRetry={installed.refetch} />;
  if (installed.state === "error") {
    return (
      <div className="page-error" role="alert">
        <h2>Sandbox status failed to load</h2>
        <p className="muted">{installed.message}</p>
        <Button onClick={installed.refetch}>Retry</Button>
      </div>
    );
  }
  return installed.state === "installed" ? <>{children}</> : null;
}
