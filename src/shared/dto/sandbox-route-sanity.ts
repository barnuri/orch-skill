import { z } from "zod";

export const RouteSelectionSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(50) });
export type RouteSelection = z.infer<typeof RouteSelectionSchema>;

export const RouteSanityRowsSchema = z.object({ rows: z.array(z.unknown()), running: z.boolean() });
export const RoutePreviewSchema = z.object({ combos: z.array(z.unknown()), callCount: z.number().int().nonnegative() });
export const RouteCancelSchema = z.object({ cancelled: z.boolean() });
