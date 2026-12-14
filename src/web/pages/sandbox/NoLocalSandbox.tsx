import { useQuery } from "@tanstack/react-query";
import { hostsApi } from "../../api/hosts";
import { Button, EmptyState } from "../../components";
import { switchHost } from "../../shell/switch-host";
import { SANDBOX_HOST_ID, SANDBOX_HOST_SUFFIX } from "../../../shared/sandbox-host";
import type { HostRegistration } from "../../../shared/types/hosts";

/** The first host in the switcher that has a sandbox of its own, other than this PC's. */
export function hostWithSandbox(hosts: readonly HostRegistration[]): HostRegistration | null {
  return hosts.find((host) => host.id !== SANDBOX_HOST_ID && host.id.endsWith(SANDBOX_HOST_SUFFIX)) ?? null;
}

/** The calm state of every Sandbox screen on a host that has no sandbox. No request to the dispatcher is made. */
export function NoLocalSandbox() {
  const hosts = useQuery({ queryKey: ["hosts"], queryFn: () => hostsApi.list(), staleTime: 30_000 });
  const target = hostWithSandbox(hosts.data?.items ?? []);
  return (
    <EmptyState
      title="No sandbox on this PC"
      action={target === null ? undefined : <Button onClick={() => switchHost(target)}>Use {target.name}</Button>}
    >
      {target === null ? "Install one from Setup, or add a host that has a sandbox." : `Use ${target.name}: it has the sandbox.`}
    </EmptyState>
  );
}
