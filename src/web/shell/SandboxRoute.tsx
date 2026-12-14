import { useEffect, type ReactNode } from "react";

import { useNoLocalSandbox, useSandboxVisible } from "../api/queries";
import { PageLoader } from "../components/Skeleton";

/**
 * Shows its children only when the server says the Sandbox section is visible. The owner of a host
 * without agent-sandbox may open Setup (`setup`) to reach the Install card. Otherwise `#/sandbox/*` goes to the home page.
 */
export function SandboxRoute({ children, setup = false }: { readonly children: ReactNode; readonly setup?: boolean }) {
  const { visible, install, settled } = useSandboxVisible();
  const none = useNoLocalSandbox();
  const allowed = visible || none || (setup && install);
  useEffect(() => {
    if (settled && !allowed) location.replace("#/");
  }, [settled, allowed]);
  if (!settled) return <PageLoader label="Loading page…" />;
  return allowed ? <>{children}</> : null;
}
