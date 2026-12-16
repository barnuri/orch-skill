import { z } from "zod";

/** One hub model with its llm-hub rank and composite (0..100). */
export const HubRankSchema = z.object({ id: z.string(), key: z.string(), rank: z.number(), composite: z.number() });

/** `GET /api/hub-rankings`: the llm-hub `/api/rankings` of this host's hub. Never carries a key. */
export const HubRankingsSchema = z.object({
  hub: z.string().nullable(),
  ok: z.boolean(),
  error: z.string().nullable(),
  generated: z.string().nullable(),
  fetchedAt: z.string().nullable(),
  models: z.array(HubRankSchema),
});
export type HubRankingsDto = z.infer<typeof HubRankingsSchema>;
