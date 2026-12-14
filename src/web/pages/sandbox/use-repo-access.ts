import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { SandboxRepoAccess } from "../../../shared/dto/sandbox";
import { hostQueryKey } from "../../api/hosts";
import { ApiFailure } from "../../api/queries";
import type { NonOk } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { sandboxErrorText } from "./sandbox-error";

const SEARCH_DELAY_MS = 250;

export interface RepoAccessView {
  readonly repos: readonly SandboxRepoAccess[];
  readonly total: number;
  readonly state: "loading" | "error" | "ready";
  readonly message: string;
  readonly search: string;
  readonly allowedOnly: boolean;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  /** The repo a change is running for, or null. */
  readonly pending: string | null;
  /** The text of the last failed change, or an empty string. */
  readonly changeError: string;
  readonly setSearch: (value: string) => void;
  readonly setAllowedOnly: (value: boolean) => void;
  readonly loadMore: () => void;
  readonly refetch: () => void;
  readonly setAllowed: (repo: string, allowed: boolean) => void;
}

/** Every repository the sandbox token reaches, paged and searchable, plus the allow and remove actions. */
export function useRepoAccess(): RepoAccessView {
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [allowedOnly, setAllowedOnly] = useState(false);
  const [changeError, setChangeError] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);
  const root = `${hostQueryKey()}:sandbox-repo-access`;
  const query = useInfiniteQuery({
    queryKey: [root, term, allowedOnly],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const result = await sandboxApi.listAccessibleRepos({ q: term, page: pageParam, allowedOnly });
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    getNextPageParam: (last) => (last.has_more ? last.page + 1 : undefined),
  });
  const mutation = useMutation({
    mutationFn: async ({ repo, allowed }: { readonly repo: string; readonly allowed: boolean }) => {
      const result = allowed ? await sandboxApi.allowRepo(repo) : await sandboxApi.disallowRepo(repo);
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    onMutate: () => setChangeError(""),
    onError: (error) => setChangeError(sandboxErrorText(error instanceof Error ? error.message : String(error))),
    onSettled: async () => {
      await Promise.all([client.invalidateQueries({ queryKey: [root] }), client.invalidateQueries({ queryKey: [`${hostQueryKey()}:sandbox-repos`] })]);
    },
  });
  const pages = query.data?.pages ?? [];
  const state = query.error !== null ? "error" : query.isPending ? "loading" : "ready";
  return {
    repos: pages.flatMap((page) => page.repos),
    total: pages[0]?.total ?? 0,
    state,
    message: query.error === null ? "" : sandboxErrorText(query.error.message),
    search,
    allowedOnly,
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    pending: mutation.isPending ? mutation.variables.repo : null,
    changeError,
    setSearch,
    setAllowedOnly,
    loadMore: () => void query.fetchNextPage(),
    refetch: () => void query.refetch(),
    setAllowed: (repo, allowed) => mutation.mutate({ repo, allowed }),
  };
}
