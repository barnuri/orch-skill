export interface HubRank {
  readonly id: string;
  readonly key: string;
  readonly rank: number;
  readonly composite: number;
}

/** The leaderboard key of a model id, like llm-hub's `SmartAutoBenchmarks::key` for the common forms. */
export function rankKey(modelId: string): string {
  const last = (modelId.split("/").pop() ?? "").toLowerCase().replace(/\[.*\]$/, "");
  return last.replace(/:free$/, "").replace(/-free$/, "").replace(/\./g, "-").replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "").replace(/-(instruct|it|preview|latest)$/, "");
}

/** The hub rank of a profile model: exact id, then a hub id ending in `/<model>`, then the same leaderboard key. */
export function rankOf(model: string, ranks: readonly HubRank[]): HubRank | null {
  if (model === "") return null;
  const exact = ranks.find((r) => r.id === model) ?? ranks.find((r) => r.id.endsWith(`/${model}`) || model.endsWith(`/${r.id}`));
  if (exact !== undefined) return exact;
  const key = rankKey(model);
  return ranks.find((r) => r.key === key) ?? null;
}

