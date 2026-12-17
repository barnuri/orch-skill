import { useQuery } from "@tanstack/react-query";
import type { SandboxWaiting } from "../../../shared/dto/sandbox";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import { useSandboxVisible } from "../../api/queries";
import { sandboxApi } from "../../api/sandbox";
import type { NonOk } from "../../api/result";
import { sandboxErrorText } from "./sandbox-error";
import { useShowTest } from "./show-test-repos";
import { useShowNotWanted } from "./not-wanted";
import { viewerOffsetMinutes } from "./use-overview";

/** The list refreshes every 15 s. */
export const WAITING_REFRESH_MS = 15_000;

export interface WaitingState {
  readonly state: "loading" | "error" | "ready";
  readonly message: string;
  readonly data: SandboxWaiting | null;
  readonly refetch: () => void;
}

export const WAITING_QUERY_PREFIX = "sandbox-waiting";

export function useSandboxWaiting(enabled = true): WaitingState {
  const offset = viewerOffsetMinutes();
  const showTest = useShowTest();
  const showNotWanted = useShowNotWanted();
  const query = useQuery({
    queryKey: [`${hostQueryKey()}:${WAITING_QUERY_PREFIX}:${offset}:${showTest ? "test" : "live"}:${showNotWanted ? "nw" : "no-nw"}`],
    enabled,
    queryFn: async (): Promise<SandboxWaiting> => {
      const result = await sandboxApi.waiting(offset, showTest, showNotWanted);
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    refetchInterval: WAITING_REFRESH_MS,
    retry: false,
  });
  const refetch = (): void => void query.refetch();
  if (query.data !== undefined) return { state: "ready", message: "", data: query.data, refetch };
  if (query.error !== null) return { state: "error", message: sandboxErrorText(query.error.message), data: null, refetch };
  return { state: "loading", message: "", data: null, refetch };
}

/** The badge in the Sandbox menu: rows that wait for the owner. Null while unknown, so no badge shows. */
export function useWaitingCount(): number | null {
  const { visible } = useSandboxVisible();
  const waiting = useSandboxWaiting(visible);
  return waiting.data === null ? null : waiting.data.count;
}
