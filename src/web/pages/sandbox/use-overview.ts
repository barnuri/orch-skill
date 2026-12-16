import { useQuery } from "@tanstack/react-query";
import type { SandboxOverview } from "../../../shared/dto/sandbox";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import type { NonOk } from "../../api/result";
import { POLL_MS } from "../../lib/constants";
import { sandboxErrorText } from "./sandbox-error";
import { useShowTest } from "./show-test-repos";

/** Minutes the viewer's clock is ahead of UTC, so the server buckets days in the viewer's calendar. */
export function viewerOffsetMinutes(now: Date = new Date()): number {
  return -now.getTimezoneOffset();
}

export interface OverviewState {
  readonly state: "loading" | "error" | "ready";
  readonly message: string;
  readonly data: SandboxOverview | null;
  readonly refetch: () => void;
}

/** True when the week has any task, so an empty install shows an empty state rather than zeros. */
export function weekHasTasks(overview: SandboxOverview): boolean {
  return overview.week.tasks > 0;
}

export function useSandboxOverview(): OverviewState {
  const offset = viewerOffsetMinutes();
  const showTest = useShowTest();
  const query = useQuery({
    queryKey: [`${hostQueryKey()}:sandbox-overview:${offset}:${showTest ? "test" : "live"}`],
    queryFn: async (): Promise<SandboxOverview> => {
      const result = await sandboxApi.overview(offset, showTest);
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    refetchInterval: POLL_MS,
  });
  const refetch = (): void => void query.refetch();
  if (query.data !== undefined) return { state: "ready", message: "", data: query.data, refetch };
  if (query.error !== null) return { state: "error", message: sandboxErrorText(query.error.message), data: null, refetch };
  return { state: "loading", message: "", data: null, refetch };
}
