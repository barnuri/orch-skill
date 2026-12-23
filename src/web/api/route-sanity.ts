import { z } from "zod";
import { api } from "./client";
import type { ApiResult } from "./result";
import { updateBase } from "./sandbox";

const candidate = z.object({ host: z.string(), route: z.string(), provider: z.string(), harness: z.string(), model: z.string(), unavailableReason: z.string().nullable(), free: z.boolean() });
const attempt = z.object({ at: z.string(), result: z.enum(["success", "failed", "cancelled", "unproven", "fallback"]), actualModel: z.string().nullable(), reason: z.string() });
const state = z.object({ id: z.string(), lastVerifiedSuccess: z.string().nullable(), latestAttempt: attempt.nullable() });
const listSchema = z.object({ rows: z.array(z.object({ candidate, state })), running: z.boolean() });
const previewSchema = z.object({ combos: z.array(candidate), callCount: z.number() });
const cancelSchema = z.object({ cancelled: z.boolean() });

export type RouteSanityList = z.infer<typeof listSchema>;
export type RouteSanityRow = RouteSanityList["rows"][number];
export type RouteSanityPreview = z.infer<typeof previewSchema>;

/** Owner-only client of `/api/sandbox/route-sanity`, on the orch of the sandbox owner. Nothing runs without an explicit id list. */
export const routeSanityApi = {
  list: (hostId: string): Promise<ApiResult<RouteSanityList>> => api.request("GET", `${updateBase(hostId)}/sandbox/route-sanity`, listSchema, { quiet: true }),
  preview: (hostId: string, ids: readonly string[]): Promise<ApiResult<RouteSanityPreview>> => api.request("POST", `${updateBase(hostId)}/sandbox/route-sanity/preview`, previewSchema, { body: { ids } }),
  run: (hostId: string, ids: readonly string[]): Promise<ApiResult<RouteSanityPreview>> => api.request("POST", `${updateBase(hostId)}/sandbox/route-sanity/run`, previewSchema, { body: { ids } }),
  cancel: (hostId: string): Promise<ApiResult<{ cancelled: boolean }>> => api.request("POST", `${updateBase(hostId)}/sandbox/route-sanity/cancel`, cancelSchema, { body: {} }),
};
