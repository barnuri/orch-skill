import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Ranking, RankingRefresh, RankingSaved, RankingTest } from "../../../shared/dto/sandbox-ranking";
import { useSelectedHost } from "../../api/host-store";
import { useSandboxVisible } from "../../api/queries";
import { rankingApi } from "../../api/sandbox";
import type { ApiResult } from "../../api/result";

const IDLE_MS = 30_000;
const RUNNING_MS = 2_000;

export interface RankingView {
  readonly enabled: boolean;
  readonly ranking: Ranking | null;
  readonly loading: boolean;
  /** Saves a pasted key (mode 600 on the host). The key is not kept here. Returns an error sentence or null. */
  readonly saveKey: (id: string, key: string) => Promise<string | null>;
  /** Saves a pasted or uploaded export. Returns an error sentence or null. */
  readonly saveExport: (id: string, text: string) => Promise<string | null>;
  readonly removeStored: (id: string) => Promise<string | null>;
  readonly test: (id: string) => Promise<RankingTest>;
  /** Starts the fetch. The hook polls until it ends. Returns an error sentence or null. */
  readonly refresh: () => Promise<string | null>;
}

export function useRanking(): RankingView {
  const host = useSelectedHost();
  const { install } = useSandboxVisible();
  const client = useQueryClient();
  const queryKey = ["ranking", host.id];
  const query = useQuery({
    queryKey,
    enabled: install,
    staleTime: IDLE_MS,
    refetchInterval: (state) => (state.state.data?.refresh.state === "running" ? RUNNING_MS : IDLE_MS),
    retry: false,
    queryFn: async (): Promise<Ranking | null> => {
      const result = await rankingApi.list(host.id);
      return result.kind === "ok" ? result.body : null;
    },
  });
  const save = useMutation({
    mutationFn: async (call: () => Promise<ApiResult<RankingSaved>>): Promise<string | null> => {
      const result = await call();
      if (result.kind !== "ok") return "The save failed. Nothing was confirmed. Check that the key is one token without spaces.";
      client.setQueryData(queryKey, result.body.ranking);
      return null;
    },
  });
  const test = async (id: string): Promise<RankingTest> => {
    const result = await rankingApi.test(host.id, id);
    return result.kind === "ok" ? result.body : { id: id as RankingTest["id"], ok: false, state: "unreachable", detail: "The orch server did not answer. Reload the page, then test again.", rows: null, checkedAt: new Date().toISOString() };
  };
  const refresh = async (): Promise<string | null> => {
    const result = await rankingApi.refresh(host.id);
    if (result.kind !== "ok") return "The refresh did not start. Reload the page and try again.";
    client.setQueryData(queryKey, (old: Ranking | null | undefined) => (old === null || old === undefined ? old : { ...old, refresh: result.body as RankingRefresh }));
    await query.refetch();
    return null;
  };
  return {
    enabled: install,
    ranking: query.data ?? null,
    loading: query.isLoading,
    saveKey: (id, key) => save.mutateAsync(() => rankingApi.saveKey(host.id, id, key)),
    saveExport: (id, text) => save.mutateAsync(() => rankingApi.saveExport(host.id, id, text)),
    removeStored: (id) => save.mutateAsync(() => rankingApi.removeStored(host.id, id)),
    test,
    refresh,
  };
}
