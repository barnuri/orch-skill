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
  /** Deletes the saved key that ends with `last4`. */
  readonly remove: (provider: string, last4: string) => Promise<FreeKeySaved | string>;
  /** Turns the saved key that ends with `last4` on or off. */
  readonly setEnabled: (provider: string, last4: string, enabled: boolean) => Promise<FreeKeySaved | string>;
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
  const mutation = useMutation({
    mutationFn: async (call: () => Promise<ApiResult<FreeKeySaved>>): Promise<FreeKeySaved | string> => {
      const result = await call();
      if (result.kind !== "ok") return "The change failed. Nothing was confirmed.";
      client.setQueryData(queryKey, result.body.keys);
      return result.body;
    },
  });
  const refresh = async (): Promise<FreeKeys | null> => (await query.refetch()).data ?? null;
  return {
    enabled,
    keys: query.data ?? null,
    loading: enabled && query.isPending,
    refresh,
    save: (provider, input) => mutation.mutateAsync(() => freeKeysApi.save(host.id, provider, input)),
    remove: (provider, last4) => mutation.mutateAsync(() => freeKeysApi.remove(host.id, provider, last4)),
    setEnabled: (provider, last4, on) => mutation.mutateAsync(() => freeKeysApi.setEnabled(host.id, provider, last4, on)),
  };
}
