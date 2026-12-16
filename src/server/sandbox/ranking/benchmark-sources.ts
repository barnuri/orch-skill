import type { RankingSourceId } from "../../../shared/dto/sandbox-ranking";

export type BenchKind = "coding" | "chat";

export interface BenchmarkSource {
  /** The id written to `model-benchmarks.json`. */
  readonly id: string;
  /** The id of the card row and the credential catalog entry. */
  readonly cardId: RankingSourceId;
  readonly name: string;
  readonly url: string;
  readonly metric: string;
  readonly kinds: readonly BenchKind[];
  readonly weight?: number;
  readonly weights?: Readonly<Partial<Record<BenchKind, number>>>;
  /** The raw value that maps to quality 0 and to quality 10. */
  readonly floor: number;
  readonly top: number;
  readonly attribution?: string;
  readonly terms?: string;
  readonly note?: string;
}

/**
 * The sources of llm-hub's `data/model-benchmarks.json`: the same list, weights and scales as
 * llm-hub's `scripts/fetch-benchmarks.mjs` (docs/benchmark-sources.md in llm-hub). The Rust side
 * reads only the per-kind quality this list produces.
 */
export const BENCHMARK_SOURCES: readonly BenchmarkSource[] = [
  {
    id: "swe-bench-verified-bash-only",
    cardId: "swe-bench",
    name: "SWE-bench Verified (mini-SWE-agent, bash only)",
    url: "https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json",
    metric: "% resolved",
    kinds: ["coding"],
    weight: 3,
    floor: 40,
    top: 80,
  },
  {
    id: "aider-polyglot",
    cardId: "aider-polyglot",
    name: "Aider polyglot",
    url: "https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml",
    metric: "% pass rate (2 tries)",
    kinds: ["coding"],
    weight: 2,
    floor: 20,
    top: 90,
  },
  {
    id: "artificial-analysis-intelligence-index",
    cardId: "artificial-analysis",
    name: "Artificial Analysis Intelligence Index",
    url: "https://artificialanalysis.ai/api/v2/language/models/free",
    metric: "Intelligence Index (0-100)",
    kinds: ["coding", "chat"],
    weights: { coding: 2, chat: 1 },
    floor: 10,
    top: 60,
    attribution: "Data: Artificial Analysis, https://artificialanalysis.ai/",
    terms: "https://artificialanalysis.ai/data-api/docs (free API: x-api-key, 100 requests per 24 hours, attribution required)",
    note: "The site's terms forbid scraping, so only the official API is used. AA no longer publishes a separate Coding Index.",
  },
  {
    id: "lmarena-text-overall",
    cardId: "lmarena",
    name: "LMArena text leaderboard, overall (Elo)",
    url: "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset",
    metric: "Arena rating (Elo)",
    kinds: ["chat"],
    weight: 3,
    floor: 1100,
    top: 1550,
    attribution: "Data: LMArena (lmarena-ai/leaderboard-dataset, CC-BY-4.0), https://arena.ai/leaderboard",
    note: "arena.ai answers scripts with a Cloudflare challenge and is never fetched. The public Hugging Face dataset (config text, split latest) is read through datasets-server.",
  },
  {
    id: "hf-open-llm-leaderboard",
    cardId: "hf-open-llm",
    name: "Hugging Face Open LLM Leaderboard v2 (average)",
    url: "https://huggingface.co/datasets/open-llm-leaderboard/contents",
    metric: "Average of 6 evaluations (0-100)",
    kinds: ["chat"],
    weight: 1,
    floor: 10,
    top: 50,
    attribution: "Data: Hugging Face Open LLM Leaderboard (open-llm-leaderboard/contents), https://huggingface.co/spaces/open-llm-leaderboard/open_llm_leaderboard",
    note: "Read through the Hugging Face datasets-server API (HF_TOKEN optional). Only rows of the model's own publisher count. Archived in 2025.",
  },
  {
    id: "bridgebench-overall",
    cardId: "bridgebench",
    name: "BridgeBench overall rating",
    url: "https://bridgebench.ai/leaderboard",
    metric: "BridgeBench rating (0-1000)",
    kinds: ["coding"],
    weight: 2,
    floor: 400,
    top: 800,
    attribution: "Data: BridgeBench, https://bridgebench.ai/leaderboard",
    note: "bridgebench.ai publishes no API or dataset. Use an export you saved yourself (JSON or CSV with model and rating columns).",
  },
];

/** Weight of `source` inside `kind`, or 0 when the source does not feed that kind. */
export function weightOf(source: BenchmarkSource, kind: BenchKind): number {
  if (!source.kinds.includes(kind)) return 0;
  return source.weights?.[kind] ?? source.weight ?? 1;
}

export function sourceByCardId(id: string): BenchmarkSource | undefined {
  return BENCHMARK_SOURCES.find((source) => source.cardId === id);
}
