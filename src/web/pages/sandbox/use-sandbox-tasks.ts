import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import type { NonOk } from "../../api/result";
import { POLL_MS } from "../../lib/constants";
import { GROUPS_KEY } from "./use-sandbox-groups";
import { WAITING_QUERY_PREFIX } from "./use-waiting";

export const TASKS_KEY = "sandbox-tasks";

export function refreshAfterDismissal(client: QueryClient): Promise<void> {
  const host = hostQueryKey();
  const keys = [TASKS_KEY, GROUPS_KEY, "sandbox-overview", WAITING_QUERY_PREFIX];
  return client.invalidateQueries({ predicate: (query) => keys.some((key) => String(query.queryKey[0]).startsWith(`${host}:${key}`)) });
}

export function useSandboxTasks() {
  return useQuery({
    queryKey: [`${hostQueryKey()}:${TASKS_KEY}`],
    queryFn: async (): Promise<SandboxTask[]> => {
      const result = await sandboxApi.listTasks();
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    refetchInterval: POLL_MS,
  });
}
