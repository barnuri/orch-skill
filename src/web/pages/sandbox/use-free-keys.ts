import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FreeKeyInput, FreeKeys, FreeKeySaved } from "../../../shared/dto/sandbox-free-keys";
import { isSandboxHostId } from "../../../shared/sandbox-host";
import { useSelectedHost } from "../../api/host-store";
import { LOCAL_HOST } from "../../api/hosts";
import { useSandboxVisible } from "../../api/queries";
import { freeKeysApi } from "../../api/sandbox";

const REFRESH_MS = 20_000;

export interface FreeKeysView {
  /** The owner on This PC or on a sandbox host. Any other host has no free-key card. */
  readonly enabled: boolean;
  readonly keys: FreeKeys | null;
  readonly loading: boolean;
  /** Writes the key, updates the cluster and returns each step's result. The key leaves this call and is not kept. */
  /** Reads the states again now. */
  readonly refresh: () => Promise<FreeKeys | null>;
  readonly save: (provider: string, input: FreeKeyInput) => Promise<FreeKeySaved | string>;
}

export function useFreeKeys(): FreeKeysView {
  const host = useSelectedHost();
  const { install } = useSandboxVisible();
  const client = useQueryClient();
  const enabled = install && (host.id === LOCAL_HOST.id || isSandboxHostId(host.id));
  const queryKey = ["free-keys", host.id];
  const query = useQuery({
    queryKey,
    enabled,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    retry: false,
    queryFn: async (): Promise<FreeKeys | null> => {
      const result = await freeKeysApi.list(host.id);
      return result.kind === "ok" ? result.body : null;
    },
  });
  const mutation = useMutation({
    mutationFn: async ({ provider, input }: { readonly provider: string; readonly input: FreeKeyInput }): Promise<FreeKeySaved | string> => {
      const result = await freeKeysApi.save(host.id, provider, input);
      if (result.kind !== "ok") return "The save failed. Nothing was confirmed.";
      client.setQueryData(queryKey, result.body.keys);
      return result.body;
    },
  });
  const refresh = async (): Promise<FreeKeys | null> => (await query.refetch()).data ?? null;
  return { enabled, keys: query.data ?? null, loading: enabled && query.isPending, refresh, save: (provider, input) => mutation.mutateAsync({ provider, input }) };
}
