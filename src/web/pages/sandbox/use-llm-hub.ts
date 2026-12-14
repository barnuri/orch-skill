import { useQuery } from "@tanstack/react-query";
import type { SandboxLlmHub } from "../../../shared/dto/sandbox-llm-hub";
import { sandboxParentId } from "../../../shared/sandbox-host";
import { useSelectedHost } from "../../api/host-store";
import { LOCAL_HOST } from "../../api/hosts";
import { useSandboxVisible } from "../../api/queries";
import { sandboxApi } from "../../api/sandbox";

/** The UI address when the server has not answered yet. The autostart forwards the hub here. */
export const DEFAULT_LLM_HUB_URL = "http://127.0.0.1:6742";
const REFRESH_MS = 15_000;

export interface LlmHubView {
  /** True when the selected host has a sandbox. The probe runs on the parent host. */
  readonly enabled: boolean;
  /** True when the hub forward lives on this Mac, so the URL opens here. A remote host shows it as text. */
  readonly local: boolean;
  readonly url: string;
  readonly hub: SandboxLlmHub | null;
  readonly loading: boolean;
  readonly refetch: () => void;
}

export function useLlmHub(): LlmHubView {
  const host = useSelectedHost();
  const { visible } = useSandboxVisible();
  const enabled = visible;
  const query = useQuery({
    queryKey: ["llm-hub", host.id],
    enabled,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    retry: false,
    queryFn: async (): Promise<SandboxLlmHub | null> => {
      const result = await sandboxApi.llmHub();
      return result.kind === "ok" ? result.body : null;
    },
  });
  const local = (sandboxParentId(host.id) ?? host.id) === LOCAL_HOST.id;
  return { enabled, local, url: query.data?.url ?? DEFAULT_LLM_HUB_URL, hub: query.data ?? null, loading: enabled && query.isPending, refetch: () => void query.refetch() };
}
