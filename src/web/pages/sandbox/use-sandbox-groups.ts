import { useQuery } from "@tanstack/react-query";
import type { SandboxGroup } from "../../../shared/dto/sandbox";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import type { NonOk } from "../../api/result";
import { POLL_MS } from "../../lib/constants";

export const GROUPS_KEY = "sandbox-task-groups";

export function useSandboxGroups() {
  return useQuery({
    queryKey: [`${hostQueryKey()}:${GROUPS_KEY}`],
    queryFn: async (): Promise<SandboxGroup[]> => {
      const result = await sandboxApi.listGroups();
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    refetchInterval: POLL_MS,
  });
}
