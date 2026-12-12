import { useQuery } from "@tanstack/react-query";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import type { NonOk } from "../../api/result";
import { POLL_MS } from "../../lib/constants";

export const TASKS_KEY = "sandbox-tasks";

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
