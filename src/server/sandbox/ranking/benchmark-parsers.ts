/** One leaderboard row: `key` is the normalized model name, `raw` the source's own value. */
export interface BenchRow {
  readonly key: string;
  readonly raw: number;
  readonly label: string;
  readonly date: string;
}

const ALIASES: Readonly<Record<string, string>> = {
  "claude-4-5-opus": "claude-opus-4-5",
  "claude-4-opus": "claude-opus-4",
  "claude-4-sonnet": "claude-sonnet-4",
  "claude-4-1-opus": "claude-opus-4-1",
};

/** Normalizes a model name to the key llm-hub's `SmartAutoBenchmarks::key` produces. */
export function normalize(raw: string): string {
  let name = raw.toLowerCase().trim().split("/").pop() ?? "";
  name = name.replace(/\(.*?\)/g, "").replace(/,.*$/, "").trim().replace(/\s+/g, "-");
  const dot = name.indexOf(".");
  const dash = name.indexOf("-");
  if (dot > 0 && (dash < 0 || dot < dash) && /^[a-z]+$/.test(name.slice(0, dot))) name = name.slice(dot + 1);
  name = name.replace(/\./g, "-");
  for (;;) {
    const next = name
      .replace(/:free$/, "")
      .replace(/(-v?\d+)?:\d+$/, "")
      .replace(/-v\d+$/, "")
      .replace(/-\d{4}-\d{2}-\d{2}$/, "")
      .replace(/-\d{8}$/, "")
      .replace(/-(it|instruct|preview|latest|diff|free)$/, "");
    if (next === name) break;
    name = next;
  }
  return ALIASES[name] ?? name;
}

interface SweResult {
  readonly tags?: readonly string[];
  readonly resolved: number;
  readonly name: string;
  readonly date?: string;
}

/** Best SWE-bench Verified score per model, from single-model mini-SWE-agent runs only. */
export function parseSweBench(json: { readonly leaderboards?: readonly { readonly name: string; readonly results?: readonly SweResult[] }[] }): BenchRow[] {
  const board = json.leaderboards?.find((entry) => entry.name === "Verified");
  const rows: BenchRow[] = [];
  for (const result of board?.results ?? []) {
    const tags = result.tags ?? [];
    const models = tags.filter((tag) => tag.startsWith("Model: "));
    const model = models[0];
    if (models.length !== 1 || model === undefined || !tags.some((tag) => tag.startsWith("Mini: "))) continue;
    rows.push({ key: normalize(model.slice(7)), raw: result.resolved, label: result.name, date: result.date ?? "" });
  }
  return rows;
}

/** Best Aider polyglot pass rate per model. Rows that combine two models are skipped. */
export function parseAider(yaml: string): BenchRow[] {
  const rows: BenchRow[] = [];
  let row: { model?: string; raw?: number; date?: string } | null = null;
  const flush = (): void => {
    if (row?.model !== undefined && !row.model.includes("+") && Number.isFinite(row.raw)) {
      rows.push({ key: normalize(row.model), raw: row.raw as number, label: row.model, date: row.date ?? "" });
    }
  };
  for (const line of yaml.split("\n")) {
    if (line.startsWith("- ")) {
      flush();
      row = {};
    }
    const match = line.match(/^[- ] ?(model|pass_rate_2|date):\s*(.*)$/);
    if (row === null || match === null) continue;
    const value = (match[2] ?? "").trim().replace(/^['"]|['"]$/g, "");
    if (match[1] === "model") row.model = value;
    if (match[1] === "pass_rate_2") row.raw = Number(value);
    if (match[1] === "date") row.date = value;
  }
  flush();
  return rows;
}

/** AA free API page: `data[]` with `name` and `evaluations.artificial_analysis_intelligence_index`. */
export function parseArtificialAnalysis(json: { readonly data?: readonly { readonly name?: string; readonly release_date?: string; readonly evaluations?: Record<string, unknown> }[] } | null): BenchRow[] {
  const rows: BenchRow[] = [];
  for (const model of json?.data ?? []) {
    const raw = model.evaluations?.["artificial_analysis_intelligence_index"];
    if (typeof raw !== "number" || model.name === undefined || model.name === "") continue;
    rows.push({ key: normalize(model.name), raw, label: model.name, date: model.release_date ?? "" });
  }
  return rows;
}

/** LMArena rows from datasets-server: only the `overall` category counts. */
export function parseArena(json: { readonly rows?: readonly { readonly row?: { category?: string; rating?: unknown; model_name?: string; leaderboard_publish_date?: string } }[] } | null): BenchRow[] {
  const rows: BenchRow[] = [];
  for (const { row } of json?.rows ?? []) {
    if (row?.category !== "overall" || typeof row.rating !== "number" || row.model_name === undefined || row.model_name === "") continue;
    rows.push({ key: normalize(row.model_name), raw: row.rating, label: row.model_name, date: row.leaderboard_publish_date ?? "" });
  }
  return rows;
}

/** Publishers whose Open LLM Leaderboard rows name an official model. */
export const HF_OFFICIAL_ORGS: ReadonlySet<string> = new Set(["meta-llama", "qwen", "google", "mistralai", "microsoft", "deepseek-ai", "01-ai", "tiiuae", "cohereforai", "ibm-granite", "nvidia", "allenai", "internlm", "thudm", "upstage"]);

/** Open LLM Leaderboard rows from datasets-server: `fullname` and `Average ⬆️`, official publishers only. */
export function parseHfOpenLlm(json: { readonly rows?: readonly { readonly row?: Readonly<Record<string, unknown>> }[] } | null): BenchRow[] {
  const rows: BenchRow[] = [];
  for (const { row } of json?.rows ?? []) {
    const name = row?.["fullname"];
    const raw = row?.["Average ⬆️"];
    if (typeof name !== "string" || typeof raw !== "number") continue;
    if (!HF_OFFICIAL_ORGS.has((name.split("/")[0] ?? "").toLowerCase())) continue;
    const date = row?.["Submission Date"];
    rows.push({ key: normalize(name), raw, label: name, date: typeof date === "string" ? date : "" });
  }
  return rows;
}

/** A user-saved BridgeBench export: a JSON array or CSV with `model` and `rating` (optional `date`). */
export function parseBridgeBench(text: string): BenchRow[] {
  const trimmed = text.trim();
  let records: Record<string, unknown>[];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as unknown;
    const wrapped = parsed as { models?: Record<string, unknown>[]; data?: Record<string, unknown>[] };
    records = Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : (wrapped.models ?? wrapped.data ?? []);
  } else {
    const [header = "", ...lines] = trimmed.split(/\r?\n/).filter(Boolean);
    const columns = header.split(",").map((column) => column.trim().toLowerCase());
    records = lines.map((line) => Object.fromEntries(line.split(",").map((cell, index) => [columns[index] ?? String(index), cell.trim()])));
  }
  const rows: BenchRow[] = [];
  for (const record of records) {
    const model = record["model"] ?? record["name"];
    const raw = Number(record["rating"] ?? record["score"] ?? record["overall"]);
    if (model === undefined || model === "" || !Number.isFinite(raw)) continue;
    rows.push({ key: normalize(String(model)), raw, label: String(model), date: String(record["date"] ?? "") });
  }
  return rows;
}
