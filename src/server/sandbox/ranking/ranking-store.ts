import { existsSync, mkdirSync, statSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { BenchmarkFile } from "./benchmark-build";

export const RANKING_DIR_ENV = "ORCH_SANDBOX_RANKING_DIR";
export const BENCHMARK_FILE_NAME = "model-benchmarks.json";

/** `<state dir>/ranking` next to the secrets directory, unless the environment names another directory. */
export function resolveRankingDir(secretsDir: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env[RANKING_DIR_ENV]?.trim();
  return configured !== undefined && configured !== "" ? configured : join(dirname(secretsDir), "ranking");
}

/** The benchmark file of this host: the last result of Refresh rankings, in the shape llm-hub reads. */
export class RankingStore {
  constructor(readonly dir: string) {}

  get path(): string {
    return join(this.dir, BENCHMARK_FILE_NAME);
  }

  /** Modification time of the benchmark file in ms, 0 when absent. */
  modifiedMs(): number {
    try {
      return statSync(this.path).mtimeMs;
    } catch {
      return 0;
    }
  }

  read(): BenchmarkFile | null {
    if (!existsSync(this.path)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<BenchmarkFile>;
      return Array.isArray(parsed.models) && Array.isArray(parsed.sources) ? (parsed as BenchmarkFile) : null;
    } catch {
      return null;
    }
  }

  /** Writes through a temp file, so a reader never sees half a file. */
  write(file: BenchmarkFile): void {
    mkdirSync(this.dir, { recursive: true });
    const temp = `${this.path}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`);
      renameSync(temp, this.path);
    } catch (error: unknown) {
      if (existsSync(temp)) unlinkSync(temp);
      throw error;
    }
  }
}
