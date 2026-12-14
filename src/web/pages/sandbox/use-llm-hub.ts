import { useQuery } from "@tanstack/react-query";
import type { SandboxLlmHub } from "../../../shared/dto/sandbox-llm-hub";
import { sandboxParentId } from "../../../shared/sandbox-host";
import { useSelectedHost } from "../../api/host-store";
import { hostsApi, LOCAL_HOST } from "../../api/hosts";
import { remoteHubUrl } from "./remote-hub-url";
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
  /** The address of the hub on a remote host, open from this Mac. Null for this Mac or an unknown address. */
  readonly remoteUrl: string | null;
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
  const parentId = sandboxParentId(host.id) ?? host.id;
  const local = parentId === LOCAL_HOST.id;
  const hosts = useQuery({ queryKey: ["hosts"], queryFn: () => hostsApi.list(), staleTime: 30_000, enabled: enabled && !local });
  const parent = hosts.data?.items.find((item) => item.id === parentId);
  const hubUrl = query.data?.url ?? DEFAULT_LLM_HUB_URL;
  const remoteUrl = local || parent === undefined ? null : remoteHubUrl(parent.url, hubUrl);
  return { enabled, local, remoteUrl, url: query.data?.url ?? DEFAULT_LLM_HUB_URL, hub: query.data ?? null, loading: enabled && query.isPending, refetch: () => void query.refetch() };
}
