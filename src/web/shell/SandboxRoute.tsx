import { useEffect, type ReactNode } from "react";

import { useSandboxVisible } from "../api/queries";
import { PageLoader } from "../components/Skeleton";

/** Shows its children only when the server says the Sandbox section is visible. Otherwise `#/sandbox/*` goes to the home page. */
export function SandboxRoute({ children }: { readonly children: ReactNode }) {
  const { visible, settled } = useSandboxVisible();
  useEffect(() => {
    if (settled && !visible) location.replace("#/");
  }, [settled, visible]);
  if (!settled) return <PageLoader label="Loading page…" />;
  return visible ? <>{children}</> : null;
}
