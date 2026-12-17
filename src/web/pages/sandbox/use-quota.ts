import { useQuery } from "@tanstack/react-query";
import { useSelectedHost } from "../../api/host-store";
import { useSandboxVisible } from "../../api/queries";
import { sandboxApi } from "../../api/sandbox";
import { useBudget } from "./use-budget";
import { useFreeKeys } from "./use-free-keys";
import { buildQuotaCards, type HarnessAvail, type QuotaCardData } from "./quota-view";

export function useQuota(): { readonly loading: boolean; readonly cards: readonly QuotaCardData[]; readonly hubDown: boolean } {
  const host = useSelectedHost();
  const { visible } = useSandboxVisible();
  const { budget, loading } = useBudget();
  const free = useFreeKeys();
  const avail = useQuery({
    queryKey: ["sandbox-harness-availability", host.id], enabled: visible, refetchInterval: 20_000, retry: false,
    queryFn: async (): Promise<HarnessAvail | null> => {
      const result = await sandboxApi.harnessAvailability();
      return result.kind === "ok" ? result.body.harnesses : null;
    },
  });
  const cards = buildQuotaCards(budget, free.keys?.rows ?? [], avail.data ?? null);
  return { loading: loading || free.loading, cards, hubDown: free.keys?.hub === "down" };
}
