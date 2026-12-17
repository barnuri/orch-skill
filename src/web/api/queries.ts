import { QueryClient, useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { DocumentKind } from "../../shared/types/document-kind";
import { POLL_MS } from "../lib/constants";
import { api } from "./client";
import { hostQueryKey, LOCAL_HOST, selectedHostSnapshot } from "./hosts";
import { readCachedCapabilities, writeCachedCapabilities } from "./capability-cache";
import type { ApiResult, NonOk } from "./result";
import { describeFailure } from "./result";
import type { LoadedEnvelope } from "./schemas";

/** A document envelope plus the ETag it came with: the `If-Match` of the next save. */
export interface LoadedDocument extends LoadedEnvelope {
  etag: string;
}

/** Thrown by a queryFn so react-query keeps the failure; `result` is the original non-ok outcome. */
export class ApiFailure extends Error {
  constructor(readonly result: NonOk) {
    super(describeFailure(result, "request failed"));
  }
}

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 0 } },
});

interface Cached {
  etag: string;
  body: unknown;
}

// Conditional GETs: the last body and ETag per query key. A 304 answers with the cached body, so
// react-query's structural sharing sees the same object and the page does not re-render.
const cache = new Map<string, Cached>();

export function dropEtags(): void {
  cache.clear();
}

export function dropEtag(key: string): void {
  cache.delete(key);
}

export async function conditionalGet<T, R = T>(
  key: string,
  fetcher: (etag: string | null) => Promise<ApiResult<T>>,
  shape: (body: T, etag: string) => R = (body) => body as unknown as R,
): Promise<R> {
  const previous = cache.get(key);
  let result = await fetcher(previous?.etag ?? null);
  if (result.kind === "unchanged") {
    if (previous !== undefined) {
      return previous.body as R;
    }
    result = await fetcher(null);
  }
  if (result.kind === "ok") {
    const shaped = shape(result.body, result.etag ?? "");
    if (result.etag !== null) {
      cache.set(key, { etag: result.etag, body: shaped });
    }
    return shaped;
  }
  throw new ApiFailure(result as NonOk);
}

const scopedKey = (key: string): string => `${hostQueryKey()}:${key}`;

export const keys = {
  active: "active",
  schedules: "schedules",
  harnesses: "harnesses",
  dashboardHealth: "dashboard-health",
  statusSources: "status-sources",
  capabilities: "capabilities",
  sandboxBudget: "sandbox-budget",
  sandboxStats: "sandbox-stats",
  freeKeys: "free-keys",
  githubApp: "github-app",
  githubInstallations: "github-installations",
  githubRepositories: (installationId: number): string => `github-repositories:${installationId}`,
  document: (kind: DocumentKind): string => `document:${kind}`,
} as const;

let forceHarnessProbe = false;

/** The refresh button on the harnesses page skips the server's probe cache, like Re-detect. */
export function forceNextHarnessProbe(): void {
  forceHarnessProbe = true;
}

export function useActive() {
  const key = scopedKey(keys.active);
  return useQuery({
    queryKey: [key],
    queryFn: () => conditionalGet(key, (etag) => api.getActive(etag)),
    refetchInterval: POLL_MS,
  });
}

/** `poll` false is for pages that only need the document's current value (profile names). */
export function useDocument(kind: DocumentKind, poll = true): UseQueryResult<LoadedDocument> {
  const key = scopedKey(keys.document(kind));
  return useQuery({
    queryKey: [key],
    queryFn: () =>
      conditionalGet(key, (etag) => api.getDocument(kind, etag), (body, etag): LoadedDocument => ({ ...body, etag })),
    refetchInterval: poll ? POLL_MS : false,
    refetchOnWindowFocus: poll,
    staleTime: poll ? 0 : 60_000,
  });
}

export function useSchedules() {
  const key = scopedKey(keys.schedules);
  return useQuery({
    queryKey: [key],
    queryFn: () => conditionalGet(key, (etag) => api.getSchedules(etag)),
    refetchInterval: POLL_MS,
  });
}

/** `visible`: the Sandbox section is shown here. `install`: the owner may open the overview and its Install card, even before agent-sandbox is installed. Loading, an error or an older server all mean hidden. */
export function useSandboxVisible(): { readonly visible: boolean; readonly install: boolean; readonly settled: boolean } {
  const hostId = selectedHostSnapshot().id;
  // Paint from the last answer of this host at once; the fresh answer replaces it. A slow or failing host keeps the cached one.
  const stored = typeof localStorage === "undefined" ? undefined : readCachedCapabilities(localStorage, hostId);
  // Only a "shown" answer is used early: a cached "hidden" must never redirect before the fresh answer arrives.
  const cached = stored !== undefined && (stored.sandbox || stored.sandboxInstall) ? stored : undefined;
  const query = useQuery({
    queryKey: [scopedKey(keys.capabilities)],
    staleTime: 60_000,
    retry: false,
    ...(cached === undefined ? {} : { initialData: cached, initialDataUpdatedAt: 0 }),
    queryFn: async () => {
      const result = await api.getCapabilities();
      if (result.kind === "ok") {
        if (typeof localStorage !== "undefined") writeCachedCapabilities(localStorage, hostId, result.body);
        return result.body;
      }
      return cached ?? { sandbox: false, sandboxInstall: false };
    },
  });
  return { visible: query.data?.sandbox === true, install: query.data?.sandboxInstall === true, settled: !query.isPending };
}

/** This PC is the selected host, its owner may install a sandbox, and none runs here: every Sandbox screen shows the empty state. */
export function useNoLocalSandbox(): boolean {
  const { visible, install } = useSandboxVisible();
  return selectedHostSnapshot().id === LOCAL_HOST.id && !visible && install;
}

export function useStatusSources() {
  return useQuery({
    queryKey: [scopedKey(keys.statusSources)],
    queryFn: async () => {
      const result = await api.getStatusSources();
      if (result.kind !== "ok") {
        throw new ApiFailure(result as NonOk);
      }
      return result.body;
    },
    refetchInterval: POLL_MS,
  });
}

export function useGitHubApp() {
  return useQuery({
    queryKey: [scopedKey(keys.githubApp)],
    queryFn: async () => {
      const result = await api.getGitHubApp();
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
  });
}

export function useGitHubInstallations(enabled = true) {
  return useQuery({
    queryKey: [scopedKey(keys.githubInstallations)],
    enabled,
    queryFn: async () => {
      const result = await api.getGitHubInstallations();
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
  });
}

export function useGitHubRepositories(installationId: number | null) {
  return useQuery({
    queryKey: [scopedKey(keys.githubRepositories(installationId ?? 0))],
    enabled: installationId !== null,
    queryFn: async () => {
      if (installationId === null) throw new Error("installation id is required");
      const result = await api.getGitHubRepositories(installationId);
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
  });
}

/** `sandbox` reads the orch that owns the sandbox: the Sandbox pages, not the Health page. */
export function useDashboardHealth(sandbox = false) {
  return useQuery({
    queryKey: [scopedKey(sandbox ? `sandbox-${keys.dashboardHealth}` : keys.dashboardHealth)],
    queryFn: async () => {
      const result = await api.getDashboardHealth(sandbox);
      if (result.kind !== "ok") {
        throw new ApiFailure(result as NonOk);
      }
      return result.body;
    },
    refetchInterval: POLL_MS,
  });
}

export function useHarnesses() {
  return useQuery({
    queryKey: [scopedKey(keys.harnesses)],
    queryFn: async () => {
      const force = forceHarnessProbe;
      forceHarnessProbe = false;
      const result = await api.getHarnesses(force);
      if (result.kind !== "ok") {
        throw new ApiFailure(result as NonOk);
      }
      return result.body;
    },
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
}

export function invalidateDocument(kind: DocumentKind): Promise<void> {
  const key = scopedKey(keys.document(kind));
  dropEtag(key);
  return queryClient.invalidateQueries({ queryKey: [key] });
}

export function invalidateGitHubApp(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: [scopedKey(keys.githubApp)] });
}

export function invalidateGitHubRepositories(): Promise<void> {
  const prefix = scopedKey("github-repositories:");
  return queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith(prefix) });
}

export function invalidateSchedules(): Promise<void> {
  const key = scopedKey(keys.schedules);
  dropEtag(key);
  return queryClient.invalidateQueries({ queryKey: [key] });
}

const MIN_REFRESH_MS = 450;

/**
 * The refresh button: drops every cached "unchanged" tag and refetches the active queries at once,
 * bypassing the conditional caches. Takes at least MIN_REFRESH_MS so the spinner is seen even when
 * the server answers instantly.
 */
export async function refreshPage(routeKind: string): Promise<void> {
  dropEtags();
  if (routeKind === "harnesses") {
    forceNextHarnessProbe();
  }
  await Promise.all([
    queryClient.refetchQueries({ type: "active" }),
    new Promise<void>((done) => setTimeout(done, MIN_REFRESH_MS)),
  ]);
}

/** llm-hub ranks of this host's hub models (`GET /api/hub-rankings`). The server caches 10 minutes. */
export function useHubRankings() {
  return useQuery({
    queryKey: [scopedKey("hub-rankings")],
    queryFn: async () => {
      const result = await api.getHubRankings();
      if (result.kind !== "ok") {
        throw new ApiFailure(result as NonOk);
      }
      return result.body;
    },
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
  });
}
