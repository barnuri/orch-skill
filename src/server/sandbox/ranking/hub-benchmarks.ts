import type { RankingHub } from "../../../shared/dto/sandbox-ranking";
import type { BenchmarkFile } from "./benchmark-build";

const TIMEOUT_MS = 10_000;

export type PushResult = "saved" | "old_image" | "down" | "rejected";

/**
 * The benchmark endpoint of the in-cluster llm-hub: GET /api/benchmarks says where its data comes from, PUT /api/benchmarks
 * stores a new file on the hub's data volume (the hub reads it at start). An image without the endpoint answers 404.
 */
export class HubBenchmarks {
  constructor(private readonly request: typeof fetch = fetch) {}

  async status(baseUrl: string): Promise<RankingHub> {
    try {
      const response = await this.request(`${baseUrl}/api/benchmarks`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 404) return { state: "old_image", generated: null, models: null };
      if (!response.ok) return { state: "down", generated: null, models: null };
      const body = (await response.json()) as { origin?: unknown; generated?: unknown; models?: unknown };
      return {
        state: body.origin === "override" ? "override" : "embedded",
        generated: typeof body.generated === "string" ? body.generated : null,
        models: typeof body.models === "number" ? body.models : null,
      };
    } catch {
      return { state: "down", generated: null, models: null };
    }
  }

  async push(baseUrl: string, file: BenchmarkFile): Promise<PushResult> {
    try {
      const response = await this.request(`${baseUrl}/api/benchmarks`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(file), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 404 || response.status === 405) return "old_image";
      return response.ok ? "saved" : "rejected";
    } catch {
      return "down";
    }
  }
}
