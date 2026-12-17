import { useQuery } from "@tanstack/react-query";
import type { BudgetView } from "../../../shared/dto/sandbox";
import { useSelectedHost } from "../../api/host-store";
import { keys, useSandboxVisible } from "../../api/queries";
import { sandboxApi } from "../../api/sandbox";

const REFRESH_MS = 10_000;

export interface BudgetState {
  readonly enabled: boolean;
  readonly budget: BudgetView | null;
  readonly loading: boolean;
}

/** The budget board data: every model source with its limits, refreshed every 10 s. */
export function useBudget(): BudgetState {
  const host = useSelectedHost();
  const { visible } = useSandboxVisible();
  const query = useQuery({
    queryKey: [keys.sandboxBudget, host.id],
    enabled: visible,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    retry: false,
    queryFn: async (): Promise<BudgetView | null> => {
      const result = await sandboxApi.budget(host.id);
      return result.kind === "ok" ? result.body : null;
    },
  });
  return { enabled: visible, budget: query.data ?? null, loading: visible && query.isPending };
}
