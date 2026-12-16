import { BENCHMARK_SOURCES, type BenchmarkSource } from "./benchmark-sources";
import { buildBenchmarkFile, type BenchmarkFile, type SourceRows, type SourceState } from "./benchmark-build";
import { parseAider, parseArena, parseHfOpenLlm, parseArtificialAnalysis, parseBridgeBench, parseSweBench, type BenchRow } from "./benchmark-parsers";

/** The status notes `RankingService` maps to a row status. A note starts with one of these. */
export const NOTE_NEEDS_KEY = "needs a free key";
export const NOTE_INVALID_KEY = "invalid key";
export const NOTE_NEEDS_EXPORT = "needs an export";

/** A source that cannot be read: the message is the status note, so it must hold no key. */
export class SourceUnavailableError extends Error {}

export interface FetchInputs {
  /** The Artificial Analysis key, or an empty string. Never logged. */
  readonly artificialAnalysisKey: string;
  /** The text of the BridgeBench export, or an empty string. */
  readonly bridgebenchExport: string;
  readonly request?: typeof fetch;
}

const AA_PAGE_LIMIT = 10;
const ARENA_PAGE_LIMIT = 20;
const ARENA_PAGE = 100;
const TIMEOUT_MS = 20_000;
const HF_PAGE_LIMIT = 80;
export const HF_ROWS = "https://datasets-server.huggingface.co/rows?dataset=open-llm-leaderboard/contents&config=default&split=train";
const ARENA_FILTER = "https://datasets-server.huggingface.co/filter?dataset=lmarena-ai/leaderboard-dataset&config=text&split=latest";

async function getText(request: typeof fetch, url: string, headers: Record<string, string> = {}): Promise<string> {
  const response = await request(url, { headers: { "user-agent": "agent-sandbox-ranking/1.0", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new HttpStatusError(response.status);
  return response.text();
}

export class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** Pages through a JSON API: `url(page)` returns the URL, `more(json)` says whether another page exists. */
async function getPages(request: typeof fetch, url: (page: number) => string, more: (json: unknown) => boolean, limit: number, headers: Record<string, string> = {}): Promise<unknown[]> {
  const pages: unknown[] = [];
  for (let page = 1; page <= limit; page += 1) {
    const json = JSON.parse(await getText(request, url(page), headers)) as unknown;
    pages.push(json);
    if (!more(json)) break;
  }
  return pages;
}

/** One page of the Artificial Analysis API, used by the key test and the fetch. Maps 401, 403 and 429 to a clear error. */
export async function fetchArtificialAnalysisPage(request: typeof fetch, key: string, page: number): Promise<unknown> {
  const source = BENCHMARK_SOURCES.find((candidate) => candidate.cardId === "artificial-analysis");
  try {
    return JSON.parse(await getText(request, `${source?.url ?? ""}?page=${page}`, { "x-api-key": key })) as unknown;
  } catch (error: unknown) {
    if (error instanceof HttpStatusError && (error.status === 401 || error.status === 403)) throw new SourceUnavailableError(`${NOTE_INVALID_KEY} (HTTP ${error.status})`);
    if (error instanceof HttpStatusError && error.status === 429) throw new SourceUnavailableError("rate limited (HTTP 429): the free API allows 100 requests per 24 hours");
    throw error;
  }
}

type Fetcher = (source: BenchmarkSource, inputs: FetchInputs, request: typeof fetch) => Promise<BenchRow[]>;

const FETCHERS: Readonly<Record<string, Fetcher>> = {
  "swe-bench-verified-bash-only": async (source, _inputs, request) => parseSweBench(JSON.parse(await getText(request, source.url))),
  "aider-polyglot": async (source, _inputs, request) => parseAider(await getText(request, source.url)),
  "artificial-analysis-intelligence-index": async (_source, inputs, request) => {
    if (inputs.artificialAnalysisKey === "") throw new SourceUnavailableError(`${NOTE_NEEDS_KEY}: paste one in the Ranking data card (create it at https://artificialanalysis.ai/data-api)`);
    const rows: BenchRow[] = [];
    for (let page = 1; page <= AA_PAGE_LIMIT; page += 1) {
      const json = (await fetchArtificialAnalysisPage(request, inputs.artificialAnalysisKey, page)) as { pagination?: { has_more?: boolean } };
      rows.push(...parseArtificialAnalysis(json as never));
      if (json.pagination?.has_more !== true) break;
    }
    return rows;
  },
  "lmarena-text-overall": async (_source, _inputs, request) => {
    const where = encodeURIComponent("\"category\"='overall'");
    const pages = await getPages(request, (page) => `${ARENA_FILTER}&where=${where}&offset=${(page - 1) * ARENA_PAGE}&length=${ARENA_PAGE}`, (json) => ((json as { rows?: unknown[] }).rows?.length ?? 0) === ARENA_PAGE, ARENA_PAGE_LIMIT);
    return pages.flatMap((page) => parseArena(page as never));
  },
  "hf-open-llm-leaderboard": async (_source, _inputs, request) => {
    const token = process.env["HF_TOKEN"] ?? "";
    const headers: Record<string, string> = token === "" ? {} : { authorization: `Bearer ${token}` };
    const pages = await getPages(request, (page) => `${HF_ROWS}&offset=${(page - 1) * ARENA_PAGE}&length=${ARENA_PAGE}`, (json) => ((json as { rows?: unknown[] }).rows?.length ?? 0) === ARENA_PAGE, HF_PAGE_LIMIT, headers);
    return pages.flatMap((page) => parseHfOpenLlm(page as never));
  },
  "bridgebench-overall": async (_source, inputs) => {
    if (inputs.bridgebenchExport === "") throw new SourceUnavailableError(`${NOTE_NEEDS_EXPORT}: paste a leaderboard export in the Ranking data card`);
    return parseBridgeBench(inputs.bridgebenchExport);
  },
};

export interface CollectedBenchmarks {
  readonly file: BenchmarkFile;
  readonly statuses: Readonly<Record<string, SourceState>>;
}

/** Fetches every source. A failing source is recorded as unavailable with its reason, the others still count. */
export async function collectBenchmarks(inputs: FetchInputs, fetched: string): Promise<CollectedBenchmarks> {
  const request = inputs.request ?? fetch;
  const perSource: SourceRows[] = [];
  const statuses: Record<string, SourceState> = {};
  for (const source of BENCHMARK_SOURCES) {
    try {
      const rows = await (FETCHERS[source.id] as Fetcher)(source, inputs, request);
      if (rows.length === 0) throw new SourceUnavailableError("no rows");
      perSource.push({ source, rows });
      statuses[source.id] = { status: "ok" };
    } catch (error: unknown) {
      statuses[source.id] = { status: "unavailable", note: noteOf(error) };
    }
  }
  return { file: buildBenchmarkFile(perSource, fetched, statuses), statuses };
}

/** A safe one-line reason. A raw error text is cut so it cannot carry a header or a key. */
function noteOf(error: unknown): string {
  if (error instanceof SourceUnavailableError || error instanceof HttpStatusError) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return "the source did not answer in time";
  return "the source answered in an unexpected format or could not be reached";
}
