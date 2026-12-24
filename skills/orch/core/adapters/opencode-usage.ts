// OpenCode `run --format json` events: usage capture and human text. Event shape: {type, sessionID, part}.
// step_finish part: {id, messageID, type:"step-finish", cost, tokens:{input, output, reasoning, cache:{read, write}}}.
// Only token counts are kept: no raw events, prompts or payloads reach usage.json. cost is a harness estimate and is not billed.
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function events(stdout: string): any[] {
  const out: any[] = [];
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try { const e = JSON.parse(t); if (e && typeof e === "object") out.push(e); } catch {}
  }
  return out;
}

/** Human text: the text parts joined. Output with no JSON event at all (an older CLI) passes through unchanged. */
export function opencodeText(stdout: string): string {
  const evs = events(stdout);
  // An OpenCode event has a string type and a part object. Plain JSON that is not an event stream stays intact.
  const isErr = (e: any) => e.type === "error" && !e.part && e.error && typeof e.error === "object";
  const errEv = evs.find(isErr);
  const hasErr = !!errEv;
  if (!hasErr && !evs.some((e) => typeof e.type === "string" && e.part && typeof e.part === "object")) return stdout;
  const text = evs.filter((e) => e.type === "text" && typeof e.part?.text === "string").map((e) => e.part.text as string).join("");
  // An error event has no part. Never echo its payload: it can hold request data.
  return text === "" && hasErr ? `OpenCode reported an error (${opencodeErrorCategory(errEv.error)}).` : text;
}

const KEYWORDS: [RegExp, string][] = [
  [/context[ _-]?(length|window|overflow)|too many tokens|maximum context/i, "context-length"],
  [/rate[ _-]?limit|too many requests/i, "rate-limit"],
  [/quota|insufficient[ _-]?(credit|balance|funds)|billing|usage limit/i, "quota"],
  [/model[ _-]?not[ _-]?found|unknown model|no such model|model .{0,40}(does not exist|not supported)/i, "model-not-found"],
  [/unauthori[sz]ed|invalid api key|authentication|forbidden/i, "auth"],
];

/** A safe error category from structured fields and fixed keywords only. Never returns any payload text. */
export function opencodeErrorCategory(err: any): string {
  const data = err && typeof err.data === "object" && err.data ? err.data : {};
  const raw = [data.statusCode, err?.statusCode, err?.status, data.status].find((v) => Number.isInteger(v));
  const code: number | undefined = raw;
  const name = typeof err?.name === "string" ? err.name : "";
  const words = [name, err?.type, err?.code, data.type, data.code, data.message, err?.message].filter((v) => typeof v === "string").join(" ");
  const http = code !== undefined && code >= 100 && code <= 599 ? `, HTTP ${code}` : "";
  if (name === "ContextOverflowError") return "context-length";
  if (name === "ProviderAuthError") return `auth${http}`;
  if (code === 429) return /quota|insufficient|billing|usage limit/i.test(words) ? "quota, HTTP 429" : "rate-limit, HTTP 429";
  if (code === 401 || code === 403) return `auth${http}`;
  if (code === 402) return "quota, HTTP 402";
  if (code === 404 && /model/i.test(words)) return "model-not-found, HTTP 404";
  for (const [re, cat] of KEYWORDS) if (re.test(words)) return `${cat}${http}`;
  if (code !== undefined && code >= 500 && code <= 599) return "server, HTTP 5xx";
  return `unknown${http}`;
}

/** The session id of the first event that has one. */
export function opencodeSessionId(stdout: string): string | null {
  for (const e of events(stdout)) if (typeof e.sessionID === "string" && e.sessionID !== "") return e.sessionID;
  return null;
}

export function opencodeUsage(stdout: string, model: string): Record<string, unknown> {
  const seen = new Set<string>();
  let input = 0, output = 0, read = 0, write = 0, steps = 0, bad = 0, estimated = false;
  for (const e of events(stdout)) {
    if (e.type !== "step_finish") continue;
    const tk = e.part?.tokens;
    if (!tk || typeof tk !== "object" || !isNum(tk.input) || !isNum(tk.output)) { bad += 1; continue; } // missing count: not a measurement, and the sum is no longer complete
    const c = tk.cache;
    if (c != null && (typeof c !== "object" || (c.read != null && !isNum(c.read)) || (c.write != null && !isNum(c.write)))) { bad += 1; continue; }
    if (e.part.estimated === true || tk.estimated === true || e.estimated === true) estimated = true;
    const key = typeof e.part.id === "string" && e.part.id !== ""
      ? `${e.part.messageID ?? ""}/${e.part.id}`
      : `${e.part.messageID ?? ""}/${tk.input}/${tk.output}/${e.timestamp ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    steps += 1;
    input += tk.input;
    output += tk.output;
    if (isNum(tk.cache?.read)) read += tk.cache.read;
    if (isNum(tk.cache?.write)) write += tk.cache.write;
  }
  if (steps === 0) return { usage_source: "absent", models: [] };
  const m = model === "" ? "" : model.includes("/") ? model : `opencode/${model}`;
  const t = { input_tokens: input, output_tokens: output, cache_read_tokens: read, cache_creation_tokens: write };
  // Some step was invalid: the sum is only a lower bound. Keep it out of the total fields so nothing reads it as the provider total.
  if (bad > 0) return { usage_source: "absent", models: [] };
  if (estimated) return { usd: 0, cost_basis: "unknown", usage_source: "estimate", ...t, models: m === "" ? [] : [{ model: m, usd: 0, ...t }] };
  return { usd: 0, cost_basis: "unknown", usage_source: "provider", ...t, models: m === "" ? [] : [{ model: m, usd: 0, ...t }] };
}
