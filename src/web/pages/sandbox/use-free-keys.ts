import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FreeKeyImportInput, FreeKeyImported, FreeKeyInput, FreeKeys, FreeKeySaved, FreeKeyTest } from "../../../shared/dto/sandbox-free-keys";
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
  /** One real tiny request to the provider through the hub. */
  readonly test: (provider: string) => Promise<FreeKeyTest>;
  /** Starts a forced probe pass for one provider, or all. Returns an error sentence or null. */
  readonly probe: (provider?: string) => Promise<string | null>;
  /** Starts one task test in the public test repository. Returns an error sentence or null. */
  readonly taskTest: (provider: string) => Promise<string | null>;
  /** Saves the order the free groups try providers in. Returns an error sentence or null. */
  readonly setOrder: (order: readonly string[]) => Promise<string | null>;
  /** Adds many keys with one hub restart. */
  readonly importKeys: (input: FreeKeyImportInput) => Promise<FreeKeyImported | string>;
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
    refetchInterval: (state) => (state.state.data?.rows.some((row) => row.taskTest?.status === "running" || row.probing) ? 5_000 : REFRESH_MS),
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
  const test = async (provider: string): Promise<FreeKeyTest> => {
    const result = await freeKeysApi.test(host.id, provider);
    return result.kind === "ok" ? result.body : { ok: false, latencyMs: null, message: "The orch server did not answer. Reload the page, then test again." };
  };
  const taskTest = async (provider: string): Promise<string | null> => {
    const result = await freeKeysApi.taskTest(host.id, provider);
    if (result.kind !== "ok") return "The task test did not start. Another test may be running.";
    await query.refetch();
    return null;
  };
  const probe = async (provider?: string): Promise<string | null> => {
    const result = await freeKeysApi.probe(host.id, provider);
    if (result.kind !== "ok") return "The probe did not start. Update the llm-hub image or check that it answers.";
    await query.refetch();
    return null;
  };
  const setOrder = async (order: readonly string[]): Promise<string | null> => {
    const result = await freeKeysApi.setOrder(host.id, order);
    if (result.kind !== "ok") return "The order was not saved. Update the llm-hub image (it needs /api/free/order), then try again.";
    client.setQueryData(queryKey, result.body);
    return null;
  };
  const importKeys = async (input: FreeKeyImportInput): Promise<FreeKeyImported | string> => {
    const result = await freeKeysApi.importKeys(host.id, input);
    if (result.kind !== "ok") return "The import failed. Nothing was confirmed.";
    client.setQueryData(queryKey, result.body.keys);
    return result.body;
  };
  const refresh = async (): Promise<FreeKeys | null> => (await query.refetch()).data ?? null;
  return {
    enabled,
    keys: query.data ?? null,
    loading: enabled && query.isPending,
    refresh,
    test,
    taskTest,
    probe,
    setOrder,
    importKeys,
    save: (provider, input) => mutation.mutateAsync(() => freeKeysApi.save(host.id, provider, input)),
    remove: (provider, last4) => mutation.mutateAsync(() => freeKeysApi.remove(host.id, provider, last4)),
    setEnabled: (provider, last4, on) => mutation.mutateAsync(() => freeKeysApi.setEnabled(host.id, provider, last4, on)),
  };
}
