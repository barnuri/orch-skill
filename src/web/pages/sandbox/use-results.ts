import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import type { NonOk } from "../../api/result";
import type { ResultsPage } from "../../../shared/dto/sandbox-results";
import { RESULTS_OLDER_TEXT, sandboxErrorText } from "./sandbox-error";
import { useShowTest } from "./show-test-repos";
import { parseResultsHash, resultsHash, resultsQuery, type ResultsView } from "./results-view";

const REFRESH_MS = 60_000;

/** The tab and filters in the URL hash. A link to another tab or filter changes the hash and this state follows. */
export function useResultsView(): { view: ResultsView; go: (next: ResultsView, push?: boolean) => void } {
  const [view, setView] = useState<ResultsView>(() => parseResultsHash(window.location.hash));
  useEffect(() => {
    const onHash = (): void => {
      if (window.location.hash.startsWith("#/sandbox/results")) setView(parseResultsHash(window.location.hash));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (next: ResultsView, push = false): void => {
    setView(next);
    const hash = resultsHash(next);
    if (push) window.location.hash = hash;
    else window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${hash}`);
  };
  return { view, go };
}

export interface ResultsState {
  readonly pages: readonly ResultsPage[];
  readonly first: ResultsPage | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => void;
  readonly refresh: () => void;
}

/** Pages of one Results tab, newest first. Counts and filter menus come from the first page. */
export function useSandboxResults(requested: ResultsView): ResultsState {
  const showTest = useShowTest();
  const view: ResultsView = { ...requested, filters: { ...requested.filters, test: showTest ? "all" : "hide" } };
  const query = useInfiniteQuery({
    queryKey: [`${hostQueryKey()}:sandbox-results`, view.kind, view.filters],
    initialPageParam: 0,
    refetchInterval: REFRESH_MS,
    retry: false,
    queryFn: async ({ pageParam }): Promise<ResultsPage> => {
      const result = await sandboxApi.results(resultsQuery(view, pageParam));
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const pages = query.data?.pages ?? [];
  return {
    pages,
    first: pages[0] ?? null,
    loading: query.isPending,
    refreshing: query.isFetching && !query.isPending && !query.isFetchingNextPage,
    error: query.error === null ? null : resultsErrorText(query.error.message),
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
    refresh: () => void query.refetch(),
  };
}

/** A 404 on the results route means the host runs an older sandbox than this page. */
function resultsErrorText(message: string): string {
  return sandboxErrorText(message) === message ? message : RESULTS_OLDER_TEXT;
}
