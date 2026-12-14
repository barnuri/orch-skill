import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FreeKeyInput, FreeKeys, FreeKeySaved } from "../../../shared/dto/sandbox-free-keys";
import { useSelectedHost } from "../../api/host-store";
import { useSandboxVisible } from "../../api/queries";
import { freeKeysApi } from "../../api/sandbox";
import type { ApiResult } from "../../api/result";

const REFRESH_MS = 20_000;

export interface FreeKeysView {
  /** The owner of a host with a sandbox: This PC, a remote host or its sandbox entry. The server reads the parent host. */
  readonly enabled: boolean;
  readonly keys: FreeKeys | null;
  readonly loading: boolean;
  /** Writes the key, updates the cluster and returns each step's result. The key leaves this call and is not kept. */
  /** Reads the states again now. */
  readonly refresh: () => Promise<FreeKeys | null>;
  readonly save: (provider: string, input: FreeKeyInput) => Promise<FreeKeySaved | string>;
  /** Deletes the key of one slot from this host and the cluster. */
  readonly remove: (provider: string, slot: number) => Promise<FreeKeySaved | string>;
  /** Switches the key of one slot off (it stays on this host) or on. */
  readonly setDisabled: (provider: string, slot: number, disabled: boolean) => Promise<FreeKeySaved | string>;
}

export function useFreeKeys(): FreeKeysView {
  const host = useSelectedHost();
  const { install } = useSandboxVisible();
  const client = useQueryClient();
  const enabled = install;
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
  const settled = (result: ApiResult<FreeKeySaved>, failure: string): FreeKeySaved | string => {
    if (result.kind !== "ok") return failure;
    client.setQueryData(queryKey, result.body.keys);
    return result.body;
  };
  const mutation = useMutation({
    mutationFn: async ({ provider, input }: { readonly provider: string; readonly input: FreeKeyInput }): Promise<FreeKeySaved | string> =>
      settled(await freeKeysApi.save(host.id, provider, input), "The save failed. Nothing was confirmed."),
  });
  const change = useMutation({
    mutationFn: async (run: () => Promise<ApiResult<FreeKeySaved>>): Promise<FreeKeySaved | string> =>
      settled(await run(), "The change failed. Nothing was confirmed."),
  });
  const refresh = async (): Promise<FreeKeys | null> => (await query.refetch()).data ?? null;
  return { enabled, keys: query.data ?? null, loading: enabled && query.isPending, refresh, save: (provider, input) => mutation.mutateAsync({ provider, input }),
    remove: (provider, slot) => change.mutateAsync(() => freeKeysApi.remove(host.id, provider, slot)),
    setDisabled: (provider, slot, disabled) => change.mutateAsync(() => freeKeysApi.setDisabled(host.id, provider, slot, disabled)),
  };
}
