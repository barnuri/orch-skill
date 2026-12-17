import { useQuery } from "@tanstack/react-query";
import type { SandboxStats } from "../../../shared/dto/sandbox";
import { useSelectedHost } from "../../api/host-store";
import { keys, useSandboxVisible } from "../../api/queries";
import { sandboxApi } from "../../api/sandbox";
import { sinceOf } from "./stats-view";

const REFRESH_MS = 30_000;

/** Dispatcher stats for a time range and kind, refreshed every 30 s. `data` is null when the dispatcher does not answer. */
export function useStats(range: string, kind: string): { readonly data: SandboxStats | null; readonly loading: boolean; readonly failed: boolean } {
  const host = useSelectedHost();
  const { visible } = useSandboxVisible();
  const query = useQuery({
    queryKey: [keys.sandboxStats, host.id, range, kind],
    enabled: visible,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    retry: false,
    queryFn: async (): Promise<SandboxStats | null> => {
      const result = await sandboxApi.stats(sinceOf(range, Date.now()), kind);
      return result.kind === "ok" ? result.body : null;
    },
  });
  return { data: query.data ?? null, loading: visible && query.isPending, failed: query.isSuccess && query.data === null };
}
