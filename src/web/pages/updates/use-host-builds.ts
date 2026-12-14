import { useQueries, useQuery } from "@tanstack/react-query";

import type { BuildInfo } from "../../../shared/types/build-info";
import { api } from "../../api/client";
import { hostApiBase, hostsApi, LOCAL_HOST } from "../../api/hosts";
import type { ApiResult } from "../../api/result";
import { isSandboxHostId } from "../../../shared/sandbox-host";
import { needsAttention, hostStatus } from "./updates-logic";
import type { HostState } from "./updates-logic";

export const HOST_BUILD_POLL_MS = 60_000;

export interface HostBuild {
  id: string;
  name: string;
  /** The remote's address; null for This PC. */
  address: string | null;
  /** Where the host runs, when that is not an ordinary machine: "inside the sandbox cluster". */
  label: string | null;
  /** Undefined while the first answer is in flight. */
  result: ApiResult<BuildInfo> | undefined;
}

export const hostBuildKey = (hostId: string): readonly unknown[] => ["updates", "build", hostId];

/** `getBuild` already turns every failure into a result, so an unreachable host is data, not a thrown error. */
export const fetchHostBuild = (hostId: string): Promise<ApiResult<BuildInfo>> => api.getBuild(hostApiBase(hostId));

/** This PC and every registered host with the answer of its `GET /api/build`. */
export function useHostBuilds(): HostBuild[] {
  const hosts = useQuery({ queryKey: ["hosts"], queryFn: () => hostsApi.list(), staleTime: 30_000 });
  const entries = [{ id: LOCAL_HOST.id, name: LOCAL_HOST.name, address: null as string | null, label: null as string | null }, ...(hosts.data?.items ?? []).map((h) => ({ id: h.id, name: h.name, address: h.url.replace(/^https?:\/\//, ""), label: h.label ?? null }))];
  const results = useQueries({
    queries: entries.map((e) => ({
      queryKey: hostBuildKey(e.id),
      queryFn: () => fetchHostBuild(e.id),
      refetchInterval: () => (typeof document !== "undefined" && document.visibilityState === "hidden" ? false : HOST_BUILD_POLL_MS),
      staleTime: HOST_BUILD_POLL_MS / 2,
    })),
  });
  return entries.map((e, i) => ({ ...e, result: results[i]?.data }));
}

/** True when any host is behind master or its last deploy failed (the amber rail dot). */
export function useUpdatesAttention(): boolean {
  const states: HostState[] = useHostBuilds().flatMap((h) => (h.result === undefined || isSandboxHostId(h.id) ? [] : [hostStatus(h.result).state]));
  return needsAttention(states);
}
