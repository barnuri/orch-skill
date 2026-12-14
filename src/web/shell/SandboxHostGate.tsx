import type { ReactNode } from "react";

import { sandboxParentId } from "../../shared/sandbox-host";
import { LOCAL_HOST, selectHost } from "../api/hosts";
import { useSelectedHost } from "../api/host-store";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";

const SANDBOX_SUFFIX = / - Agent Sandbox$/;

/**
 * A page that needs a full orch (host registry, deploys). The in-cluster orch of a sandbox host does not serve it, so the page says so
 * and offers the parent host, which does.
 */
export function SandboxHostGate({ page, children, reload = () => window.location.reload() }: { readonly page: string; readonly children: ReactNode; readonly reload?: () => void }) {
  const selected = useSelectedHost();
  const parentId = sandboxParentId(selected.id);
  if (parentId === null) return <>{children}</>;
  const parent = parentId === LOCAL_HOST.id ? LOCAL_HOST : { id: parentId, name: selected.name.replace(SANDBOX_SUFFIX, "") };
  const open = (): void => {
    selectHost(parent);
    reload();
  };
  return (
    <EmptyState title={`${page} is not available on the sandbox host`} action={<Button className="primary" onClick={open}>Open {parent.name}</Button>}>
      {selected.name} is the orch inside the sandbox cluster. It updates with the sandbox image, and it has no host registry. Open {parent.name} for this page.
    </EmptyState>
  );
}
