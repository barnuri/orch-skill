import { credentialById } from "../../../shared/credentials/credential-catalog";
import {
  RANKING_SOURCE_IDS,
  type Ranking,
  type RankingRefresh,
  type RankingRow,
  type RankingSaved,
  type RankingSourceId,
  type RankingTest,
} from "../../../shared/dto/sandbox-ranking";
import { ClusterStepError, type ClusterKeys } from "../free-keys/cluster-keys";
import type { SecretsDirectory } from "../free-keys/secrets-directory";
import type { BenchmarkFile } from "./benchmark-build";
import { collectBenchmarks, fetchArtificialAnalysisPage, HF_ROWS, HttpStatusError, NOTE_INVALID_KEY, NOTE_NEEDS_EXPORT, NOTE_NEEDS_KEY, SourceUnavailableError } from "./benchmark-fetch";
import { parseAider, parseArena, parseArtificialAnalysis, parseBridgeBench, parseHfOpenLlm, parseSweBench } from "./benchmark-parsers";
import { BENCHMARK_SOURCES, sourceByCardId } from "./benchmark-sources";
import { HubBenchmarks } from "./hub-benchmarks";
import { RankingStore } from "./ranking-store";

export const AA_KEY_FILE = "artificial-analysis-api-key";
export const BRIDGEBENCH_FILE = "bridgebench-export";

export class UnknownSourceError extends Error {}
export class NotStoredSourceError extends Error {}
export class BadExportError extends Error {}

export interface RankingServiceOptions {
  readonly secrets: SecretsDirectory;
  readonly store: RankingStore;
  readonly cluster: ClusterKeys;
  readonly hubUrl: () => string;
  readonly request?: typeof fetch;
  readonly hub?: HubBenchmarks;
  readonly now?: () => Date;
}

const IDLE: RankingRefresh = { state: "idle", startedAt: null, finishedAt: null, summary: "", command: "" };

/** Ranking data of this host: keys and exports of the sources, the benchmark file, and the push to the in-cluster llm-hub. */
export class RankingService {
  private refresh: RankingRefresh = IDLE;
  private readonly hub: HubBenchmarks;

  constructor(private readonly options: RankingServiceOptions) {
    this.hub = options.hub ?? new HubBenchmarks(options.request);
  }

  async list(): Promise<Ranking> {
    const file = this.options.store.read();
    return {
      rows: RANKING_SOURCE_IDS.map((id) => this.row(id, file)),
      generated: file?.generated ?? null,
      models: file?.models.length ?? null,
      hub: await this.hub.status(this.options.hubUrl()),
      refresh: this.refresh,
    };
  }

  /** Saves the Artificial Analysis key (mode 600). The key is never returned. */
  async saveKey(id: string, key: string): Promise<RankingSaved> {
    const source = this.known(id, "ranking-source-key");
    this.options.secrets.write(AA_KEY_FILE, key);
    return { saved: source !== undefined, rows: null, ranking: await this.list() };
  }

  /** Saves a BridgeBench export (mode 600) after it parses to at least one row. */
  async saveExport(id: string, text: string): Promise<RankingSaved> {
    this.known(id, "ranking-source-file");
    const rows = parseExport(text);
    this.options.secrets.write(BRIDGEBENCH_FILE, text);
    return { saved: true, rows, ranking: await this.list() };
  }

  /** Removes the saved key or export of a source. */
  async removeStored(id: string): Promise<RankingSaved> {
    const entry = credentialById(id);
    if (entry === undefined || !RANKING_SOURCE_IDS.includes(id as RankingSourceId)) throw new UnknownSourceError(`unknown source ${id}`);
    if (entry.kind === "ranking-source-key") this.options.secrets.remove(AA_KEY_FILE);
    else if (entry.kind === "ranking-source-file") this.options.secrets.remove(BRIDGEBENCH_FILE);
    else throw new NotStoredSourceError(`${entry.name} stores nothing`);
    return { saved: false, rows: null, ranking: await this.list() };
  }

  /** One cheap call: a keyed source with its key, a public source with a plain read, an export parsed. */
  async test(id: string): Promise<RankingTest> {
    const entry = credentialById(id);
    if (entry === undefined || !RANKING_SOURCE_IDS.includes(id as RankingSourceId)) throw new UnknownSourceError(`unknown source ${id}`);
    const sourceId = id as RankingSourceId;
    const result = (ok: boolean, state: RankingTest["state"], detail: string, rows: number | null): RankingTest => ({ id: sourceId, ok, state, detail, rows, checkedAt: this.now().toISOString() });
    if (entry.kind === "ranking-source-file") {
      const text = this.options.secrets.read(BRIDGEBENCH_FILE);
      if (text === null) return result(false, "needs_export", "No export saved yet.", null);
      try {
        const rows = parseExport(text);
        return result(true, "ok", `The export holds ${rows} models.`, rows);
      } catch (error: unknown) {
        return result(false, "bad_export", error instanceof Error ? error.message : "The export cannot be read.", null);
      }
    }
    const request = this.options.request ?? fetch;
    try {
      if (entry.kind === "ranking-source-key") {
        const key = this.options.secrets.read(AA_KEY_FILE);
        if (key === null || key === "") return result(false, "needs_key", "No key saved yet.", null);
        const rows = parseArtificialAnalysis((await fetchArtificialAnalysisPage(request, key, 1)) as never).length;
        return result(true, "ok", `The key works: the first page holds ${rows} models.`, rows);
      }
      const rows = await this.readPublic(sourceId, request);
      return result(true, "ok", `The source answered with ${rows} rows.`, rows);
    } catch (error: unknown) {
      return failure(result, error);
    }
  }

  /** Starts a fetch of every source in the background and returns at once. Poll `list()` for `refresh`. */
  startRefresh(): RankingRefresh {
    if (this.refresh.state === "running") return this.refresh;
    this.refresh = { state: "running", startedAt: this.now().toISOString(), finishedAt: null, summary: "Fetching the ranking sources…", command: "" };
    void this.runRefresh();
    return this.refresh;
  }

  /** Waits for the running refresh. For tests. */
  async settled(): Promise<RankingRefresh> {
    while (this.refresh.state === "running") await new Promise((done) => setTimeout(done, 5));
    return this.refresh;
  }

  private async runRefresh(): Promise<void> {
    const startedAt = this.refresh.startedAt;
    try {
      const collected = await collectBenchmarks(
        { artificialAnalysisKey: this.options.secrets.read(AA_KEY_FILE) ?? "", bridgebenchExport: this.options.secrets.read(BRIDGEBENCH_FILE) ?? "", ...(this.options.request === undefined ? {} : { request: this.options.request }) },
        this.now().toISOString(),
      );
      this.options.store.write(collected.file);
      const ok = Object.values(collected.statuses).filter((state) => state.status === "ok").length;
      const fetched = `${ok} of ${BENCHMARK_SOURCES.length} sources read, ${collected.file.models.length} models.`;
      const { summary, command } = await this.deliver(collected.file, fetched);
      this.refresh = { state: "done", startedAt, finishedAt: this.now().toISOString(), summary, command };
    } catch {
      this.refresh = { state: "failed", startedAt, finishedAt: this.now().toISOString(), summary: "The refresh failed before any data was saved.", command: "" };
    }
  }

  /** Pushes the new file to the hub and restarts it. An image without the endpoint gets the exact manual command. */
  private async deliver(file: BenchmarkFile, fetched: string): Promise<{ summary: string; command: string }> {
    const saved = `${fetched} Saved on this host at ${this.options.store.path}.`;
    const pushed = await this.hub.push(this.options.hubUrl(), file);
    if (pushed === "old_image") {
      return { summary: `${saved} The in-cluster llm-hub image has no benchmark endpoint yet, so it still ranks with its built-in data.`, command: `cp "${this.options.store.path}" data/model-benchmarks.json   # in the llm-hub checkout, then rebuild the image and roll out the chart` };
    }
    if (pushed !== "saved") return { summary: `${saved} The llm-hub did not take it (${pushed === "down" ? "no answer" : "it refused the file"}). Press Refresh again when it is up.`, command: "" };
    try {
      await this.options.cluster.restartHub();
    } catch (error: unknown) {
      return { summary: `${saved} The hub stored it but its restart failed: ${error instanceof ClusterStepError ? error.message : "unknown error"}.`, command: "" };
    }
    return { summary: `${saved} The llm-hub stored it and restarts to use it (about 20 seconds).`, command: "" };
  }

  private async readPublic(id: RankingSourceId, request: typeof fetch): Promise<number> {
    const source = sourceByCardId(id);
    if (source === undefined) throw new UnknownSourceError(`unknown source ${id}`);
    const probe = id === "hf-open-llm" ? `${HF_ROWS}&offset=0&length=100` : id === "lmarena" ? "https://datasets-server.huggingface.co/filter?dataset=lmarena-ai/leaderboard-dataset&config=text&split=latest&where=%22category%22%3D%27overall%27&offset=0&length=100" : source.url;
    const response = await request(probe, { headers: { "user-agent": "agent-sandbox-ranking/1.0" }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new HttpStatusError(response.status);
    const text = await response.text();
    if (id === "swe-bench") return parseSweBench(JSON.parse(text)).length;
    if (id === "aider-polyglot") return parseAider(text).length;
    if (id === "hf-open-llm") return parseHfOpenLlm(JSON.parse(text)).length;
    return parseArena(JSON.parse(text)).length;
  }

  private known(id: string, kind: "ranking-source-key" | "ranking-source-file"): ReturnType<typeof credentialById> {
    const entry = credentialById(id);
    if (entry === undefined || entry.kind !== kind) throw new NotStoredSourceError(`${id} does not take ${kind === "ranking-source-key" ? "a key" : "an export"}`);
    return entry;
  }

  private row(id: RankingSourceId, file: BenchmarkFile | null): RankingRow {
    const entry = credentialById(id);
    const source = sourceByCardId(id);
    const kind = (entry?.kind ?? "ranking-source-public") as RankingRow["kind"];
    const storedName = kind === "ranking-source-key" ? AA_KEY_FILE : kind === "ranking-source-file" ? BRIDGEBENCH_FILE : null;
    const stored = storedName !== null && this.options.secrets.has(storedName);
    const base = { id, name: entry?.name ?? id, kind, licence: source?.attribution ?? entry?.policy ?? "", stored };
    const record = file?.sources.find((candidate) => candidate.id === source?.id);
    const missing: RankingRow["status"] = kind === "ranking-source-key" ? "needs_key" : kind === "ranking-source-file" ? "needs_export" : "not_fetched";
    if (file === null || record === undefined) {
      return { ...base, status: stored || kind === "ranking-source-public" ? "not_fetched" : missing, reason: stored ? "Saved. Press Refresh rankings now." : kind === "ranking-source-public" ? "Not fetched yet." : "", lastFetch: null, modelsMatched: null };
    }
    if (record.status === "ok") {
      return { ...base, status: "ok", reason: "", lastFetch: record.fetched, modelsMatched: file.models.filter((model) => model.scores.some((score) => score.source === record.id)).length };
    }
    const note = record.note ?? "";
    const newer = storedName !== null && (this.options.secrets.modifiedMs(storedName) ?? 0) > this.options.store.modifiedMs();
    const status = statusOfNote(note, missing);
    if (stored && newer && (status === "needs_key" || status === "needs_export" || status === "invalid_key")) {
      return { ...base, status: "not_fetched", reason: "Saved after the last fetch. Press Test or Refresh rankings now.", lastFetch: record.fetched, modelsMatched: null };
    }
    return { ...base, status, reason: note, lastFetch: record.fetched, modelsMatched: null };
  }

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }
}

function statusOfNote(note: string, missing: RankingRow["status"]): RankingRow["status"] {
  if (note.startsWith(NOTE_NEEDS_KEY)) return "needs_key";
  if (note.startsWith(NOTE_NEEDS_EXPORT)) return "needs_export";
  if (note.startsWith(NOTE_INVALID_KEY)) return "invalid_key";
  return missing === "not_fetched" || note !== "" ? "failed" : missing;
}

function parseExport(text: string): number {
  try {
    const rows = parseBridgeBench(text).length;
    if (rows === 0) throw new BadExportError("No row has a model and a numeric rating. Use a CSV with model,rating columns or a JSON array.");
    return rows;
  } catch (error: unknown) {
    if (error instanceof BadExportError) throw error;
    throw new BadExportError("The text is neither valid JSON nor a CSV with model,rating columns.");
  }
}

function failure(result: (ok: boolean, state: RankingTest["state"], detail: string, rows: number | null) => RankingTest, error: unknown): RankingTest {
  if (error instanceof SourceUnavailableError) {
    if (error.message.startsWith(NOTE_INVALID_KEY)) return result(false, "invalid_key", "The key was refused (invalid key).", null);
    return result(false, "rate_limited", error.message, null);
  }
  if (error instanceof HttpStatusError) return result(false, "unreachable", `The source answered HTTP ${error.status}.`, null);
  return result(false, "unreachable", "The source could not be reached or answered in an unexpected format.", null);
}
