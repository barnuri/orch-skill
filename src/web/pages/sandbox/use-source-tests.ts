import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SourceTests } from "../../../shared/dto/sandbox-free-keys";
import { useSelectedHost } from "../../api/host-store";
import { sourceTestsApi } from "../../api/sandbox";

const REFRESH_MS = 10_000;

export interface SourceTestsState {
  readonly tests: SourceTests;
  /** Starts a test. Returns an error sentence or null. */
  readonly start: (sourceId: string) => Promise<string | null>;
  /** Some task test is running: one at a time. */
  readonly busy: boolean;
}

/** The last task test per harness or native source, refreshed every 10 s. */
export function useSourceTests(enabled: boolean): SourceTestsState {
  const host = useSelectedHost();
  const client = useQueryClient();
  const key = ["sandbox-source-tests", host.id];
  const query = useQuery({
    queryKey: key,
    enabled,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    retry: false,
    queryFn: async (): Promise<SourceTests> => {
      const result = await sourceTestsApi.list(host.id);
      return result.kind === "ok" ? result.body : {};
    },
  });
  const tests = query.data ?? {};
  const start = async (sourceId: string): Promise<string | null> => {
    const result = await sourceTestsApi.start(host.id, sourceId);
    await client.invalidateQueries({ queryKey: key });
    return result.kind === "ok" ? null : "The task test did not start (another test may be running).";
  };
  return { tests, start, busy: Object.values(tests).some((test) => test.status === "running") };
}
