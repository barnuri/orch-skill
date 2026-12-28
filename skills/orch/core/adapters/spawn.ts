// Adapter spawn: `run` (sync, stdio inherited) and `start` (detached job, stdio to job files).
// Ported from lib/adapters/adapters.sh and the run/start part of dispatch.ts. Bun built-ins only.
// ${VAR} references in a profile's env are resolved into the spawn env only, never written to state.
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, lstatSync, unlinkSync, writeFileSync, renameSync, openSync } from "node:fs";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { orchHome, paths } from "../state/home.ts";
import { confirmMiss, selfCheckReason } from "../ghosts.ts";
import { trashPath } from "../state/trash.ts";
import {
  freeOnly,
  hasHarnessDisabled,
  effectiveHarness,
  swappedModel,
  modelIdAllowed,
  modelIdResolve,
  modelSlugResolve,
  profileIsFree,
  readCatalog,
  type Catalog,
} from "./routing.ts";
import { usageRefusal } from "../../../../src/shared/profile-usage.ts";
import { isHubModel, mergeSmartAuto, modelArg, modelArgIndex, SmartAutoConfigError, SMART_AUTO_TIERS, type SmartAutoPolicy } from "./smart-auto.ts";
import { serviceModels, sharedServiceUsable, type ServiceModel } from "./opencode-service.ts";
import { loadProfilesDoc, settingFrom } from "../state/settings.ts";
import { harnessAvailable, harnessFindBinary } from "./harness.ts";
import { writeStatusSnapshot } from "../delivery/attribution.ts";
import { hubProviderEntry, type HubModel } from "../commands/hub-models.ts";
import { codexCommand, type AdapterCommand } from "./codex.ts";
import { aiderCommand } from "./aider.ts";
import { gooseCommand } from "./goose.ts";
import { kiloCommand } from "./kilo.ts";
import { childOf, parseTraceparent, formatTraceparent, recordOperation, outcomeOf, endpoint as apmEndpoint } from "../apm.ts";
import { opencodeText, opencodeUsage } from "./opencode-usage.ts";
import { cliExport, writeRouteProof } from "./opencode-route-proof.ts";
import { captureFreehandSession, explicitFreehandResume } from "./freehand-session.ts";
import { freehandCommand, freehandHubSession, freehandRefusal, freehandResult, freehandTrust, FREEHAND_REFUSED_RC } from "./freehand.ts";
import { clineCommand } from "./cline.ts";
import { copilotFreeArgv, copilotNodeDirs, isCopilotFree } from "./copilot.ts";
import { ccodeArgv, cursorHeadlessFlags, devinArgv, kiroArgv } from "./external-agents.ts";
import { antigravityCommand } from "./antigravity.ts";
import { ampCommand } from "./amp.ts";
import { dshCommand } from "./dsh.ts";
import { droidCommand, qwenCommand, kimiCommand, crushCommand, hermesCommand, junieCommand, miniCommand, openhandsCommand, auggieCommand, lettaCommand, rooCommand } from "./batch2.ts";
import { geminiCommand } from "./gemini.ts";
import { grokCommand } from "./grok.ts";

export const VALID_HARNESSES = "claude cursor-agent opencode local-llm copilot pi codex aider goose kilo cline antigravity freehand kiro devin ccode gemini amp grok dsh droid qwen kimi crush hermes junie mini openhands auggie letta roo".split(" ");
export const PROFILE_UNCONFIGURED_RC = 3;
export type Env = Record<string, string | undefined>;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SMART_AUTO_HEADER_WORKER = "x-llm-hub-smart-auto-worker";
const SMART_AUTO_HEADER_PARENT = "x-llm-hub-smart-auto-parent";
const SMART_AUTO_HEADER_ROLE = "x-llm-hub-smart-auto-role";
const SMART_AUTO_HEADER_TIER = "x-llm-hub-smart-auto-tier";
const DATA_POLICY_HEADER = "X-LLM-Hub-Data-Policy";
const PI_HUB_PROVIDER = "hub";

const err = (s: string) => void process.stderr.write(s);
const out = (s: string) => void process.stdout.write(s);

export async function resolvePrompt(p: string): Promise<string | null> {
  if (!p.startsWith("@")) return p;
  const f = p.slice(1);
  const file = Bun.file(f);
  if (!(await file.exists())) {
    err(`resolve_prompt: prompt file not found: ${f}\n`);
    return null;
  }
  return await file.text();
}

// orch_load_env_file + llm_hub_derive_v1_url, on a copy of the environment. A name the caller set wins.
export async function loadEnv(home: string, base: Env = process.env): Promise<Env> {
  const e: Env = { ...base };
  const text = await Bun.file(join(home, "env")).text().catch(() => "");
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const name = line.slice(0, i);
    if (!IDENT.test(name) || name in e) continue;
    e[name] = line.slice(i + 1);
  }
  if (e.LLM_HUB_URL && !("LLM_HUB_V1_URL" in e)) {
    let b = e.LLM_HUB_URL;
    while (b.endsWith("/")) b = b.slice(0, -1);
    if (b.endsWith("/v1")) b = b.slice(0, -3);
    e.LLM_HUB_V1_URL = `${b}/v1`;
  }
  return e;
}

export interface LoadedProfile {
  name: string;
  harness: string;
  model: string;
  modelId: string;
  behavesAs: string;
  flags: string[];
  smartAuto?: SmartAutoPolicy;
  hubRoute: boolean;
}
export type ProfileResult = { ok: true; profile: LoadedProfile } | { ok: false; rc: number };

function behavesAsOf(cat: Catalog, name: string, ref: string): string {
  const prof = cat.profiles?.[name];
  if (!prof) return "";
  const m = cat.models?.[ref];
  if (m) return m.behaves_as ?? "";
  const hit: any = Object.values(cat.models ?? {}).find((x: any) => x.slug === ref && Array.isArray(x.harnesses) && (x.harnesses.includes(prof.harness) || x.harnesses.includes(effectiveHarness(cat, prof))));
  return hit?.behaves_as ?? "";
}

const SANDBOX_LOCAL = new Set(["local", "ollama", "lmstudio", "llamacpp"]);
/** Sandbox run: only profiles with cost "free", no local route, and an installed harness may start (every node, every retry). */
export function sandboxRouteRefusal(prof: any, harness: string, env: Env): string | null {
  if (env.ORCH_SANDBOX !== "1" && env.ORCH_PROFILES_SANDBOX !== "1") return null;
  if (!profileIsFree(prof)) return `sandbox allows free profiles only (cost ${prof.cost ?? "unknown"})`;
  if (SANDBOX_LOCAL.has(harness) || prof.route === "local") return "sandbox allows no local route";
  if (harnessAvailable(harness, env) === false) return `sandbox route unavailable: harness ${harness} is not installed`;
  return null;
}

// profile_load: resolves the profile and writes its env into `e` (the spawn env).
export async function loadProfile(home: string, name: string, e: Env): Promise<ProfileResult> {
  const fail = (rc: number, msg: string): ProfileResult => (err(msg), { ok: false, rc });
  let cat: Catalog;
  try {
    cat = await readCatalog(paths.profiles(home));
  } catch (error) {
    if (error instanceof SmartAutoConfigError) { return fail(2, `${error.message}\n`); }
    return fail(1, `orch: cannot read ${paths.profiles(home)}\n`);
  }
  const prof = cat.profiles?.[name];
  if (!prof) return fail(2, `profile ${name}: unknown profile. Available: ${Object.keys(cat.profiles ?? {}).sort().join(", ")}\n`);
  let harness: string = effectiveHarness(cat, prof);
  // A swap to freehand (settings.active_harness) on a host with no container and no freehand_host_ok would end in exit 126
  // at spawn and lose the node. Keep the profile's own harness when it is usable.
  if (harness === "freehand" && prof.harness && prof.harness !== "freehand" && !hasHarnessDisabled(cat, prof.harness)
    && freehandRefusal({ ...process.env, ...e, ...(prof.freehand_host_ok === true || cat.settings?.freehand_host_ok === true ? { ORCH_FREEHAND_HOST_OK: "1" } : {}) }) !== null) harness = prof.harness;
  let modelId = e.ORCH_MODEL_ID ?? "";
  if (modelId === "") modelId = modelIdResolve(cat, name) ?? "";
  else if (!modelIdAllowed(cat, name, modelId)) return fail(2, `profile ${name}: model ${modelId} is not in allowed_models\n`);
  let model = "";
  let behavesAs = "";
  if (modelId !== "") {
    model = modelSlugResolve(cat, name, modelId) ?? "";
    behavesAs = behavesAsOf(cat, name, modelId);
  }
  const swapped = harness !== (prof.harness ?? "");
  if (swapped) {
    const sw = swappedModel(cat, prof, modelId, e.ORCH_NODE_TIER ?? "");
    if (sw.error !== "") return fail(2, `profile ${name}: ${sw.error}\n`);
    model = sw.model;
    if (cat.models?.[modelId]?.slug !== model) { modelId = ""; behavesAs = ""; }
  }
  const hubRoute = swapped || prof.route === "hub" || prof.source === "llm-hub"
    || isHubModel(model || String(prof.model ?? ""));
  if (!model && hubRoute) model = String(prof.model ?? "");
  if (!VALID_HARNESSES.includes(harness)) return fail(2, `profile ${name}: harness "${harness}" must be one of: ${VALID_HARNESSES.join(" ")}\n`);
  if (hasHarnessDisabled(cat, harness)) return fail(2, `profile ${name}: harness "${harness}" is disabled (settings.disabled_harnesses); enable it on the Harnesses page first\n`);
  if (harness === "freehand" && (prof.freehand_host_ok === true || cat.settings?.freehand_host_ok === true)) e.ORCH_FREEHAND_HOST_OK = "1";
  const sandboxRefusal = sandboxRouteRefusal(prof, harness, { ...process.env, ...e });
  if (sandboxRefusal) return fail(2, `profile ${name}: ${sandboxRefusal}\n`);
  if (freeOnly(cat) && !profileIsFree(prof)) return fail(2, `profile ${name}: is not free and settings.free_only is true\n`);
  const refusal = e.ORCH_USE === "any" ? null : usageRefusal(cat, name, e.ORCH_USE === "chat" ? "chat" : "runs");
  if (refusal) return fail(2, `${refusal}\n`);
  // Profile flags belong to the profile's own harness; a swapped harness does not get them.
  const flags = (harness === prof.harness && Array.isArray(prof.flags) ? prof.flags : []).filter((f: unknown) => f !== null && f !== false).map(String);
  const selectedModel = cat.models?.[modelId];
  if (selectedModel && Array.isArray(selectedModel.tags) && selectedModel.tags.includes("hub")) {
    e.PROFILE_MODEL_HUB = "1";
  } else { delete e.PROFILE_MODEL_HUB; }
  for (const [key, raw] of Object.entries(prof.env ?? {})) {
    if (!IDENT.test(key)) return fail(2, `profile ${name}: env key "${key}" is not a valid variable name\n`);
    let value = String(raw);
    const m = /^\$\{(.*)\}$/.exec(value);
    if (m) {
      const ref = m[1]!;
      const own: Record<string, string> = { PROFILE_NAME: name, PROFILE_HARNESS: harness, PROFILE_MODEL: model, PROFILE_MODEL_ID: modelId, PROFILE_MODEL_BEHAVES_AS: behavesAs };
      const got = IDENT.test(ref) ? (own[ref] || e[ref]) : "";
      if (!got) return fail(PROFILE_UNCONFIGURED_RC, `profile ${name}: env ${key} references unset \${${ref}}\n`);
      value = got;
    }
    e[key] = value;
  }
  for (const v of Array.isArray(prof.auth) ? prof.auth : []) {
    if (!IDENT.test(String(v)) || !e[String(v)]) return fail(PROFILE_UNCONFIGURED_RC, `profile ${name}: required auth env var ${v} is not set\n`);
  }
  return { ok: true, profile: { name, harness, model, modelId, behavesAs, flags, hubRoute, smartAuto: prof.smart_auto } };
}

// hub_tier_model: a Smart Auto selector moved to <tier>; any other model comes back unchanged.
export function hubTierModel(model: string, tier: string): string {
  if (tier === "" || !/(^|\/)hub\/smart-auto(?:-|$)/.test(model)) return model;
  const base = model.replace(new RegExp(`-(${SMART_AUTO_TIERS.join("|")})$`), "");
  return `${base}-${tier}`;
}

export function smartAutoHeaders(e: Env): string[] {
  const h: string[] = [];
  const hubRoute = e.ORCH_SMART_AUTO_HUB_ROUTE === "1";
  const policy: SmartAutoPolicy = hubRoute ? JSON.parse(e.ORCH_NODE_SMART_AUTO_POLICY ?? "{}") : {};
  if (e.ORCH_RUN_ID && e.ORCH_NODE_ID && e.ORCH_NODE_ATTEMPT && (hubRoute || e.ORCH_NODE_ROLE || e.ORCH_NODE_TIER || e.ORCH_NODE_ACCEPTANCE)) {
    h.push(`${SMART_AUTO_HEADER_WORKER}: ${e.ORCH_RUN_ID}/${e.ORCH_NODE_ID}/${e.ORCH_NODE_ATTEMPT}`, `${SMART_AUTO_HEADER_PARENT}: ${e.ORCH_RUN_ID}`);
    if (e.ORCH_NODE_ROLE) { h.push(`${SMART_AUTO_HEADER_ROLE}: ${e.ORCH_NODE_ROLE}`); }
    if (e.ORCH_NODE_TIER) { h.push(`${SMART_AUTO_HEADER_TIER}: ${e.ORCH_NODE_TIER}`); }
  } else if (policy.tier) { h.push(`${SMART_AUTO_HEADER_TIER}: ${policy.tier}`); }
  if (policy.include?.length) { h.push(`x-llm-hub-smart-auto-include: ${policy.include.join(",")}`); }
  if (policy.exclude?.length) { h.push(`x-llm-hub-smart-auto-exclude: ${policy.exclude.join(",")}`); }
  if (policy.min_context !== undefined) { h.push(`x-llm-hub-smart-auto-min-context: ${policy.min_context}`); }
  // Internal Hub inference only (hubRoute); never an external provider.
  const tpc = hubRoute && apmEndpoint(e) ? parseTraceparent(e.TRACEPARENT) : null;
  if (tpc) { h.push(`traceparent: ${formatTraceparent(tpc)}`); }
  const dataPolicy = e.ORCH_TASK_DATA_POLICY || e.ORCH_DATA_POLICY || e.ORCH_POLICY;
  if (dataPolicy) { h.push(`${DATA_POLICY_HEADER}: ${dataPolicy}`); }
  return h;
}

function mergeHeaderLines(existing: string | undefined, headers: string[]): string {
  const inherited = (existing ?? "")
    .split("\n")
    .filter((l) => !/^\s*x-llm-hub-smart-auto-/i.test(l) && !/^\s*x-llm-hub-data-policy\s*:/i.test(l) && !/^\s*traceparent\s*:/i.test(l))
    .join("\n")
    .replace(/\n+$/, "");
  return [inherited, ...headers].filter((s) => s !== "").join("\n");
}

export function claudeCustomHeaders(e: Env): string {
  return mergeHeaderLines(e.ANTHROPIC_CUSTOM_HEADERS, smartAutoHeaders(e));
}

function headerObject(lines: string[]): Record<string, string> {
  return Object.fromEntries(lines.map((line) => {
    const split = line.indexOf(": ");
    return [line.slice(0, split), line.slice(split + 2)];
  }));
}

async function resolveBin(caller: string, name: string, e: Env): Promise<string | null> {
  const p = harnessFindBinary(name, e);
  if (p) return p;
  err(`${caller}: ${name} not found on PATH\n`);
  return null;
}

async function adapterCommand(command: AdapterCommand, caller: string): Promise<number> {
  const bin = await resolveBin(caller, command.binary, command.env);
  if (!bin) return 127;
  const result = await exec([bin, ...command.argv], command.env, command.capture === true, command.liveLines);
  if (command.capture === true) {
    if (command.env.ORCH_ADAPTER_STREAM_FILE) {
      try { writeFileSync(command.env.ORCH_ADAPTER_STREAM_FILE, result.stdout); } catch {}
    }
    const transformed = command.transformOutput ? command.transformOutput(result.stdout) : result.stdout;
    if (transformed !== "") out(`${transformed}${transformed.endsWith("\n") ? "" : "\n"}`);
    await writeUsage(command, result.stdout);
    if (result.rc === 0 && command.errorOnOutput?.(result.stdout) === true) return 1;
  }
  return result.rc;
}

// Runs argv, stdout inherited unless `capture`. Returns the exit code (and stdout when captured).
// Trusted orch keeps exporter config and trace context; untrusted adapter subprocesses never get them.
const TRACE_ENV = /^(OTEL_|ORCH_APM_|TRACEPARENT$|TRACESTATE$|BAGGAGE$)/i;
export function scrubTraceEnv(e: Env): Env {
  const o: Env = {};
  for (const [k, v] of Object.entries(e)) if (!TRACE_ENV.test(k)) o[k] = v;
  return o;
}

async function exec(argv: string[], e: Env, capture = false, live?: (chunk: string) => string[]): Promise<{ rc: number; stdout: string }> {
  const proc = Bun.spawn(argv, { env: scrubTraceEnv(e) as Record<string, string>, stdin: "ignore", stdout: capture ? "pipe" : "inherit", stderr: "inherit" });
  let stdout = "";
  if (capture && live) {
    const decoder = new TextDecoder();
    for await (const part of proc.stdout as ReadableStream<Uint8Array>) {
      const chunk = decoder.decode(part, { stream: true });
      stdout += chunk;
      for (const line of live(chunk)) err(`${line}\n`);
    }
    for (const line of live("")) err(`${line}\n`);
  } else if (capture) stdout = await new Response(proc.stdout as ReadableStream).text();
  return { rc: await proc.exited, stdout };
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/** Writes $ORCH_JOB_DIR/usage.json from the command's usage hook. Usage is best effort: an error is logged, never fatal. */
async function writeUsage(command: AdapterCommand, stdout: string): Promise<void> {
  const dir = command.env.ORCH_JOB_DIR;
  if (!command.usage || !dir || !existsSync(dir)) return;
  try {
    const usage = await command.usage(stdout);
    if (usage) writeAtomic(join(dir, "usage.json"), JSON.stringify(usage) + "\n");
  } catch (e) {
    err(`adapter: usage not recorded: ${e instanceof Error ? e.message : String(e)}\n`);
  }
}

function claudeUsage(raw: any): Record<string, unknown> {
  const mu = Object.entries<any>(raw.modelUsage ?? {});
  const basis = mu.map(([, v]) => v.costBasis).filter((x) => x != null)[0];
  const u = raw.usage ?? {};
  return {
    usd: raw.total_cost_usd ?? 0,
    cost_basis: basis ?? "unknown",
    input_tokens: u.input_tokens ?? 0,
    output_tokens: u.output_tokens ?? 0,
    cache_read_tokens: u.cache_read_input_tokens ?? 0,
    cache_creation_tokens: u.cache_creation_input_tokens ?? 0,
    models: mu.map(([k, v]) => ({
      model: k,
      usd: v.costUSD ?? 0,
      input_tokens: v.inputTokens ?? 0,
      output_tokens: v.outputTokens ?? 0,
      cache_read_tokens: v.cacheReadInputTokens ?? 0,
      cache_creation_tokens: v.cacheCreationInputTokens ?? 0,
    })),
  };
}

async function adapterClaude(prompt: string, args: string[], e: Env): Promise<number> {
  const bin = await resolveBin("adapter_claude", "claude", e);
  if (!bin) return 127;
  const headers = claudeCustomHeaders(e);
  if (headers) e.ANTHROPIC_CUSTOM_HEADERS = headers;
  else delete e.ANTHROPIC_CUSTOM_HEADERS;
  const session: string[] = e.ORCH_RESUME_SESSION ? ["--resume", e.ORCH_RESUME_SESSION] : e.ORCH_SESSION_ID ? ["--session-id", e.ORCH_SESSION_ID] : [];
  const settings: string[] = [];
  if (e.ORCH_MODEL_BEHAVES_AS && e.ORCH_MODEL_SLUG) {
    const f = join(e.TMPDIR || tmpdir(), `orch-model-picker-${crypto.randomUUID().slice(0, 8)}`);
    try {
      writeFileSync(f, JSON.stringify({ modelPicker: { options: [{ model: e.ORCH_MODEL_SLUG, label: e.ORCH_MODEL_SLUG, behavesAs: e.ORCH_MODEL_BEHAVES_AS }] } }) + "\n");
      settings.push("--settings", f);
    } catch {}
  }
  const { rc, stdout } = await exec([bin, "-p", prompt, "--output-format", "json", ...session, ...settings, ...args], e, true);
  let obj: any = null;
  try {
    obj = JSON.parse(stdout);
  } catch {}
  if (rc !== 0 || obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    out(stdout + "\n");
    return rc;
  }
  out(`${obj.result ?? ""}\n`);
  const dir = e.ORCH_JOB_DIR;
  if (dir && existsSync(dir)) {
    try {
      writeAtomic(join(dir, "usage.json"), JSON.stringify(claudeUsage(obj)) + "\n");
    } catch {}
  }
  return obj.is_error === true ? 1 : 0;
}

async function adapterCursor(prompt: string, args: string[], e: Env): Promise<number> {
  const bin = await resolveBin("adapter_cursor_agent", "cursor-agent", e);
  if (!bin) return 127;
  const session = e.ORCH_RESUME_SESSION ? ["--resume", e.ORCH_RESUME_SESSION] : [];
  const headless = e.ORCH_EXTERNAL_AGENT === "1" ? cursorHeadlessFlags() : [];
  return (await exec([bin, "-p", prompt, "--output-format", "text", ...headless, ...session, ...args], e)).rc;
}

async function adapterExternal(binary: "kiro-cli" | "devin" | "ccode", prompt: string, e: Env): Promise<number> {
  const bin = await resolveBin(`adapter_${binary.replace("-", "_")}`, binary, e);
  if (!bin) return 127;
  return (await exec([bin, ...{ "kiro-cli": kiroArgv, devin: devinArgv, ccode: ccodeArgv }[binary](prompt)], e)).rc;
}

const HUB_MODELS_TTL_MS = 3_600_000;
const HUB_MODELS_TIMEOUT_MS = 2000;
const DEFAULT_HUB_LIMIT = { context: 131072, output: 32768 };

/**
 * Cache hub models for an hour. Confirm a missing requiredId with a fresh catalog.
 * Stale data can supply costs but cannot prove that a route is absent.
 */
export async function hubModelList(e: Env, home: string = orchHome(), now: number = Date.now(), requiredId?: string): Promise<HubModel[] | null> {
  const url = e.LLM_HUB_V1_URL;
  if (!url) { return null; }
  const file = join(home, "cache", "hub-models.json");
  let cached: { url?: string; at?: number; data?: HubModel[] } | null = null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.url === url && Array.isArray(parsed.data)) { cached = parsed; }
  } catch {}
  // Cache misses are not proof that a route is absent. Confirm them against the hub.
  const fallback = requiredId ? null : cached?.data ?? null;
  if (cached && typeof cached.at === "number" && now >= cached.at && now - cached.at < HUB_MODELS_TTL_MS
    && (!requiredId || cached.data?.some((item) => hubListed(item?.id, requiredId)))) return cached.data ?? null;
  try {
    const res = await fetch(`${url}/models`, {
      headers: e.LLM_HUB_KEY ? { Authorization: `Bearer ${e.LLM_HUB_KEY}` } : {},
      signal: AbortSignal.timeout(HUB_MODELS_TIMEOUT_MS),
    });
    if (!res.ok) { return fallback; }
    const body = (await res.json()) as { data?: unknown[] };
    if (!Array.isArray(body?.data) || !body.data.every((m): m is HubModel => typeof (m as HubModel)?.id === "string" && Boolean((m as HubModel).id))) return fallback;
    const data = body.data;
    try {
      mkdirSync(join(home, "cache"), { recursive: true });
      writeAtomic(file, JSON.stringify({ url, at: now, data }) + "\n");
    } catch {}
    return data;
  } catch {
    return fallback;
  }
}

/** The orch-llm-hub model entry: the hub's price and limits when its catalog lists the id (opencode records $0 without a cost). */
export function orchHubModelEntry(id: string, hub: HubModel[] | null): Record<string, unknown> {
  const fallback = { id, limit: { ...DEFAULT_HUB_LIMIT } };
  const m = hub?.find((x) => x.id === id) ?? hub?.find((x) => hubListed(x.id, id));
  if (!m) { return fallback; }
  const fresh = hubProviderEntry(m);
  const known = typeof m.context_window === "number" && m.context_window > 0;
  return { id, limit: known ? fresh.limit : fallback.limit, ...(fresh.cost ? { cost: fresh.cost } : {}) };
}

type HubLookup = (id: string) => Promise<HubModel[] | null>;

// The hub lists some routes only as their `[1m]` context tier and still serves the base id.
export function hubListed(listed: string | undefined, id: string): boolean {
  return listed === id || listed === `${id}[1m]`;
}

async function checkedHubModels(e: Env, id: string, lookup?: HubLookup): Promise<HubModel[] | null> {
  if (!/^[^/\s]+(?:\/[^/\s]+)+$/.test(id)) {
    throw new SmartAutoConfigError(`invalid hub model '${id}': expected <profile>/<model>`);
  }
  const models = await (lookup ? lookup(id) : hubModelList(e, orchHome(), Date.now(), id)).catch(() => null);
  if (models && !models.some((item) => hubListed(item.id, id))) {
    throw new SmartAutoConfigError(`invalid hub model '${id}': not listed by the hub`);
  }
  return models;
}

export async function opencodeSmartAutoConfig(e: Env, args: string[], hubModels?: HubLookup): Promise<boolean> {
  if (e.ORCH_SMART_AUTO_HUB_ROUTE !== "1") { return false; }
  const lines = smartAutoHeaders(e);
  const modelIndex = modelArgIndex(args);
  const ref = modelArg(args);
  const cfg = JSON.parse(e.OPENCODE_CONFIG_CONTENT ?? "{}");
  const slash = ref.indexOf("/");
  const configured = slash > 0 ? cfg.provider?.[ref.slice(0, slash)] : undefined;
  if (configured) {
    const base = configured.options?.baseURL;
    if (base && (base === e.LLM_HUB_V1_URL || base === "{env:LLM_HUB_V1_URL}")) {
      const key = ref.slice(slash + 1);
      await checkedHubModels(e, configured.models?.[key]?.id ?? key, hubModels);
    }
    if (!lines.length) return false;
    configured.options ??= {};
    const inherited = Object.entries(configured.options.headers ?? {}).filter(([key]) => !key.toLowerCase().startsWith("x-llm-hub-smart-auto-") && key.toLowerCase() !== "x-llm-hub-data-policy");
    configured.options.headers = { ...Object.fromEntries(inherited), ...headerObject(lines) };
  } else {
    const id = !lines.length && !ref.startsWith("llm-hub/") ? hubTierModel(ref, e.ORCH_NODE_TIER ?? "") : ref.replace(/^llm-hub\//, "");
    const models = await checkedHubModels(e, id, hubModels);
    if (!lines.length) return false;
    if (!e.LLM_HUB_V1_URL) throw new SmartAutoConfigError("opencode: Smart Auto headers require LLM_HUB_V1_URL");
    const provider = "orch-llm-hub";
    cfg.provider ??= {};
    cfg.provider[provider] = {
      npm: "@ai-sdk/openai-compatible",
      name: "llm-hub",
      options: { baseURL: e.LLM_HUB_V1_URL, apiKey: e.LLM_HUB_KEY ? "{env:LLM_HUB_KEY}" : "llm-hub", headers: headerObject(lines) },
      models: { [id]: orchHubModelEntry(id, models) },
    };
    args.splice(modelIndex, args[modelIndex]?.includes("=") ? 1 : 2, "-m", `${provider}/${id}`);
  }
  e.OPENCODE_CONFIG_CONTENT = JSON.stringify(cfg);
  return true;
}

// Flags that orch reads for itself (node add / dispatch). None of them may reach `opencode run`.
export const OPENCODE_ORCH_VALUE_FLAGS = ["--prompt", "--role", "--tier", "--acceptance", "--plan", "--task", "--after", "--origin"];
export const OPENCODE_ORCH_BOOL_FLAGS = ["--plan-backed"];
// Flags dropped here because orch passes its own standalone/server mode.
const OPENCODE_DROPPED_FLAGS = ["--pure", "--standalone"];

// stripOrchFlags: drop the flags orch reads for itself (--role, --tier, ...) so a harness CLI never sees them.
export function stripOrchFlags(args: string[]): string[] {
  const isFlag = (a: string, flags: string[]) => flags.some((f) => a === f || a.startsWith(`${f}=`));
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (isFlag(a, OPENCODE_ORCH_BOOL_FLAGS)) continue;
    if (isFlag(a, OPENCODE_ORCH_VALUE_FLAGS)) { if (!a.includes("=")) i += 1; continue; }
    rest.push(a);
  }
  return rest;
}

// opencodeArgs: split the dispatch args into the opencode server choice and the args that go to `opencode run`.
// Value flags are dropped with their value, in both `--flag value` and `--flag=value` form.
export function opencodeArgs(args: string[]): { server: string; rest: string[] } {
  let server = "--standalone";
  const rest: string[] = [];
  const isFlag = (a: string, flags: string[]) => flags.some((f) => a === f || a.startsWith(`${f}=`));
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (OPENCODE_DROPPED_FLAGS.includes(a)) continue;
    if (isFlag(a, OPENCODE_ORCH_BOOL_FLAGS)) continue;
    if (isFlag(a, OPENCODE_ORCH_VALUE_FLAGS)) {
      if (!a.includes("=")) i += 1;
      continue;
    }
    if (a === "--server" || a.startsWith("--server=")) server = "";
    rest.push(a);
  }
  return { server, rest };
}

/** settings.opencode_shared_service: default on, "false" turns it off. */
async function opencodeSharedWanted(): Promise<boolean> {
  return settingFrom(await loadProfilesDoc(orchHome()), "opencode_shared_service", "true") !== "false";
}

async function adapterOpencode(prompt: string, args: string[], e: Env): Promise<number> {
  const bin = await resolveBin("adapter_opencode", "opencode", e);
  if (!bin) return 127;
  let privateConfig: boolean;
  try {
    privateConfig = await opencodeSmartAutoConfig(e, args);
  } catch (error) {
    return (err(`opencode: ${error instanceof Error ? error.message : String(error)}\n`), 2);
  }
  // The opencode service auto-loads llm-hub models. Catalog-backed hub/model refs therefore do not
  // need a duplicated OPENCODE_CONFIG_CONTENT. Keep custom inline providers on their existing path.
  const serviceModel = (value: string): string =>
    e.OPENCODE_CONFIG_CONTENT === undefined
      && (e.PROFILE_MODEL_HUB === "1" || value.startsWith("hub/") || value.startsWith("local/"))
      ? value.startsWith("llm-hub/") ? value : `llm-hub/${hubTierModel(value, e.ORCH_NODE_TIER ?? "")}`
      : value;
  for (let i = 0; i < args.length; i += 1) {
    if (e.OPENCODE_CONFIG_CONTENT === undefined && (args[i] === "-m" || args[i] === "--model")) {
      if (args[i + 1] !== undefined) args[i + 1] = serviceModel(args[i + 1]!);
    } else if (e.OPENCODE_CONFIG_CONTENT === undefined && (args[i]?.startsWith("-m=") || args[i]?.startsWith("--model="))) {
      const value = args[i]!.slice(args[i]!.indexOf("=") + 1);
      args[i] = `${args[i]!.slice(0, args[i]!.indexOf("=") + 1)}${serviceModel(value)}`;
    }
  }
  let session: string[] = [];
  if ((e.ORCH_RESUME_SESSION ?? "").startsWith("ses")) session = ["--session", e.ORCH_RESUME_SESSION!];
  if (e.ORCH_SESSION_TITLE && session.length === 0) session = ["--title", e.ORCH_SESSION_TITLE];
  let { server, rest } = opencodeArgs(args);
  if (privateConfig && server !== "--standalone") { return (err("opencode: --server cannot use per-node Smart Auto headers\n"), 2); }
  // Shared service: no private server per node (measured: 96 MB and 6 s against 495 MB and 48 s with --standalone).
  // The shared server cannot read per-node headers. Without headers, reuse it if it serves the same upstream model.
  if (!privateConfig && server === "--standalone" && (await opencodeSharedWanted()) && (await sharedServiceUsable())) {
    if (!e.OPENCODE_CONFIG_CONTENT) server = "";
    else {
      const mapped = opencodeSharedModelArgs(rest, e, await serviceModels());
      if (mapped) {
        rest = mapped;
        delete e.OPENCODE_CONFIG_CONTENT;
        server = "";
      }
    }
  }
  const argv = ["run", prompt, "--auto", ...(server ? [server] : []), ...session, ...rest];
  // In a job (usage.json has a place to go) ask for JSON events, print only the text parts and record token usage.
  if (e.ORCH_JOB_DIR && existsSync(e.ORCH_JOB_DIR) && !rest.some((a) => a === "--format" || a.startsWith("--format="))) {
    const at = rest.findIndex((a) => a === "-m" || a === "--model" || a.startsWith("--model=") || a.startsWith("-m="));
    const model = at < 0 ? "" : rest[at]!.includes("=") ? rest[at]!.slice(rest[at]!.indexOf("=") + 1) : (rest[at + 1] ?? "");
    return adapterCommand({
      binary: "opencode", argv: [...argv, "--format", "json"], env: e, capture: true,
      transformOutput: opencodeText, usage: (stdout) => { writeRouteProof(e, stdout, cliExport(bin, e)); return opencodeUsage(stdout, model); },
    }, "adapter_opencode");
  }
  return (await exec([bin, ...argv], e)).rc;
}

const hostOf = (u: string): string => u.replace(/\/+$/, "").replace(/\/\/(localhost|0\.0\.0\.0)(?=[:/]|$)/, "//127.0.0.1");

/**
 * The `opencode run` args with the node's `-m <provider>/<model>` (a provider of OPENCODE_CONFIG_CONTENT) rewritten
 * to the shared service's provider that serves the same upstream model id at the same base URL. A Smart Auto
 * selector also takes the node tier (the tier header does not reach the shared service). null: no such model,
 * so the node keeps its private server.
 */
export function opencodeSharedModelArgs(rest: string[], e: Env, served: ServiceModel[] | null): string[] | null {
  if (!served || served.length === 0) return null;
  let cfg: any;
  try {
    cfg = JSON.parse(e.OPENCODE_CONFIG_CONTENT ?? "");
  } catch {
    return null;
  }
  const at = rest.findIndex((a) => a === "-m" || a === "--model" || a.startsWith("--model=") || a.startsWith("-m="));
  if (at < 0) return null;
  const inline = rest[at]!.includes("=");
  const ref = inline ? rest[at]!.slice(rest[at]!.indexOf("=") + 1) : (rest[at + 1] ?? "");
  const slash = ref.indexOf("/");
  if (slash <= 0) return null;
  const provider = cfg?.provider?.[ref.slice(0, slash)];
  if (!provider || typeof provider !== "object") return null;
  const key = ref.slice(slash + 1);
  const upstream = hubTierModel(String(provider.models?.[key]?.id ?? key), e.ORCH_NODE_TIER ?? "");
  const base = hostOf(String(provider.options?.baseURL ?? "").replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, v) => e[v] ?? ""));
  if (base === "") return null;
  const hit = served.find((m) => m.id === upstream && hostOf(m.baseURL) === base);
  // The service's model list can lag the hub's catalog: any service provider on the same hub base URL routes the id,
  // because the hub resolves model ids itself. Only a node whose base URL no service provider has keeps a private server.
  const providerID = hit?.providerID ?? served.find((m) => hostOf(m.baseURL) === base)?.providerID;
  if (!providerID) return null;
  const out = [...rest];
  out.splice(at, inline ? 1 : 2, "-m", `${providerID}/${hit?.id ?? upstream}`);
  return out;
}

async function adapterCopilot(prompt: string, args: string[], e: Env): Promise<number> {
  const bin = await resolveBin("adapter_copilot", "copilot", e);
  if (!bin) return 127;
  if (isCopilotFree(args, e)) {
    delete e.COPILOT_PROVIDER_HEADERS;
    return (await exec([bin, ...copilotFreeArgv(prompt, args, copilotNodeDirs(e))], e)).rc;
  }
  const headers = mergeHeaderLines(e.COPILOT_PROVIDER_HEADERS, e.ORCH_SMART_AUTO_HUB_ROUTE === "1" ? smartAutoHeaders(e) : []);
  if (headers) { e.COPILOT_PROVIDER_HEADERS = headers; }
  else { delete e.COPILOT_PROVIDER_HEADERS; }
  const sid = e.ORCH_RESUME_SESSION || e.ORCH_SESSION_ID;
  return (await exec([bin, "-p", prompt, "--silent", ...(sid ? ["--session-id", sid] : []), ...args], e)).rc;
}

function piAgentDir(model: string, e: Env): string {
  const userDir = e.PI_CODING_AGENT_DIR || join(e.HOME || homedir(), ".pi", "agent");
  let dir: string;
  if (e.ORCH_JOB_DIR && existsSync(e.ORCH_JOB_DIR)) {
    dir = join(e.ORCH_JOB_DIR, "pi-agent");
    mkdirSync(dir, { recursive: true });
  } else {
    dir = join(e.TMPDIR || tmpdir(), `orch-pi-agent-${crypto.randomUUID().slice(0, 8)}`);
    mkdirSync(dir, { recursive: true });
  }
  if (existsSync(userDir)) {
    for (const name of readdirSync(userDir)) {
      if (name === "models.json") continue;
      const target = join(dir, name);
      try {
        if (lstatSync(target, { throwIfNoEntry: false })) unlinkSync(target);
      } catch {}
      symlinkSync(join(userDir, name), target);
    }
  }
  const models = {
    providers: {
      [PI_HUB_PROVIDER]: {
        baseUrl: e.LLM_HUB_V1_URL,
        api: "openai-completions",
        apiKey: e.LLM_HUB_KEY ? "$LLM_HUB_KEY" : "llm-hub",
        // pi evaluates env and command references in headers. Escape both for literal glob strings.
        ...(e.ORCH_SMART_AUTO_HUB_ROUTE === "1" ? { headers: headerObject(smartAutoHeaders(e).map((line) => line.replace(/: (.*)$/, (_, value: string) =>
          `: ${value.replace(/\$/g, () => "$$").replace(/^!/, "$!")}`))) } : {}),
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsUsageInStreaming: false, maxTokensField: "max_tokens", requiresToolResultName: true },
        models: [{ id: model, name: model, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 32768 }],
      },
    },
  };
  writeFileSync(join(dir, "models.json"), JSON.stringify(models, null, 2) + "\n");
  return dir;
}

async function adapterPi(prompt: string, args: string[], e: Env): Promise<number> {
  const bin = await resolveBin("adapter_pi", "pi", e);
  if (!bin) return 127;
  if (!e.LLM_HUB_V1_URL) return (err("adapter_pi: LLM_HUB_URL not set (or set LLM_HUB_V1_URL directly)\n"), 1);
  const model = e.LLM_HUB_MODEL ?? "";
  if (model === "") return (err("adapter_pi: no model — give the profile a model or set LLM_HUB_MODEL\n"), 2);
  let dir: string;
  try {
    dir = piAgentDir(model, e);
  } catch {
    return (err("adapter_pi: cannot prepare the pi agent dir\n"), 1);
  }
  let session = ["--no-session"];
  const sid = e.ORCH_RESUME_SESSION || e.ORCH_SESSION_ID;
  if (e.ORCH_PI_SESSION_DIR && sid) {
    mkdirSync(e.ORCH_PI_SESSION_DIR, { recursive: true });
    session = ["--session-dir", e.ORCH_PI_SESSION_DIR, "--session-id", sid];
  }
  const env2 = { ...e, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" };
  const { rc } = await exec([bin, "--model", `${PI_HUB_PROVIDER}/${model}`, "--approve", ...session, "-p", prompt, ...args], env2);
  if (!(e.ORCH_JOB_DIR && dir === join(e.ORCH_JOB_DIR, "pi-agent"))) await trashPath(orchHome(), dir).catch(() => undefined);
  return rc;
}

async function adapterLocalLlm(prompt: string, _args: string[], e: Env): Promise<number> {
  if (!e.LLM_HUB_V1_URL) return (err("adapter_local_llm: LLM_HUB_URL not set (or set LLM_HUB_V1_URL directly)\n"), 1);
  const payload = { model: e.LLM_HUB_MODEL || "local-model", messages: [{ role: "user", content: prompt }], stream: false };
  try {
    const res = await fetch(`${e.LLM_HUB_V1_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(e.ORCH_SMART_AUTO_HUB_ROUTE === "1" ? headerObject(smartAutoHeaders(e)) : {}) },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(Number(e.LLM_HUB_TIMEOUT || 120) * 1000),
    });
    const j: any = await res.json();
    const v = j?.choices?.[0]?.message?.content ?? j?.error;
    if (v !== undefined && v !== null) out(`${typeof v === "string" ? v : JSON.stringify(v)}\n`);
    return 0;
  } catch {
    return (err(`adapter_local_llm: request to ${e.LLM_HUB_V1_URL} failed\n`), 1);
  }
}

export function adapterModel(adapter: string, e: Env): string {
  if (adapter === "claude") { return e.ANTHROPIC_MODEL ?? ""; }
  if (adapter === "copilot") { return e.COPILOT_MODEL ?? ""; }
  if (["codex", "aider", "goose", "kilo", "cline", "freehand", "grok"].includes(adapter)) return e.LLM_HUB_MODEL ?? "";
  return adapter === "pi" || adapter === "local-llm" ? e.LLM_HUB_MODEL ?? "" : "";
}

// Use the resolved profile and last CLI model. Probe a copy before start creates a job.
async function checkRoute(adapter: string, args: string[], e: Env): Promise<boolean> {
  if (e.ORCH_SMART_AUTO_HUB_ROUTE !== "1" || adapter === "claude-native") return true;
  try {
    if (adapter === "opencode") await opencodeSmartAutoConfig({ ...e }, [...args]);
    else if (!(adapter === "freehand" && args.includes("--provider"))) {
      await checkedHubModels(e, modelArg(args) || adapterModel(adapter, e));
    }
    return true;
  } catch (error) {
    err(`${adapter}: ${error instanceof Error ? error.message : String(error)}\n`);
    return false;
  }
}

export async function adapterDispatch(adapter: string, prompt: string, argsIn: string[], e: Env): Promise<number> {
  // Orch's own flags (--role, --tier, ...) never reach a harness CLI; opencode strips them itself.
  const args = adapter === "opencode" ? argsIn : stripOrchFlags(argsIn);
  if (e.ORCH_SMART_AUTO_HUB_ROUTE === undefined) { configureSmartAuto(e, isHubModel(modelArg(args) || adapterModel(adapter, e))); }
  if (adapter !== "opencode" && !await checkRoute(adapter, args, e)) return 2;
  switch (adapter) {
    case "claude-native":
      out("claude-native: no subprocess spawned; do this work directly in the current session\n");
      return 0;
    case "claude": return adapterClaude(prompt, args, e);
    case "cursor-agent": return adapterCursor(prompt, args, e);
    case "local-llm": return adapterLocalLlm(prompt, args, e);
    case "opencode": return adapterOpencode(prompt, args, e);
    case "copilot": return adapterCopilot(prompt, args, e);
    case "kiro": return adapterExternal("kiro-cli", prompt, e);
    case "devin": return adapterExternal("devin", prompt, e);
    case "ccode": return adapterExternal("ccode", prompt, e);
    case "pi": return adapterPi(prompt, args, e);
    case "codex": return adapterCommand(codexCommand(prompt, args, e), "adapter_codex");
    case "aider": return adapterCommand(aiderCommand(prompt, args, e), "adapter_aider");
    case "goose": return adapterCommand(gooseCommand(prompt, args, e), "adapter_goose");
    case "kilo": return adapterCommand(kiloCommand(prompt, args, e), "adapter_kilo");
    case "cline": return adapterCommand(clineCommand(prompt, args, e), "adapter_cline");
    case "antigravity": return adapterCommand(antigravityCommand(prompt, args, e), "adapter_antigravity");
    case "gemini": return adapterCommand(geminiCommand(prompt, args, e), "adapter_gemini");
    case "amp": return adapterCommand(ampCommand(prompt, args, e), "adapter_amp");
    case "grok": return adapterCommand(grokCommand(prompt, args, e), "adapter_grok");
    case "dsh": return adapterCommand(dshCommand(prompt, args, e), "adapter_dsh");
    case "droid": return adapterCommand(droidCommand(prompt, args, e), "adapter_droid");
    case "qwen": return adapterCommand(qwenCommand(prompt, args, e), "adapter_qwen");
    case "kimi": return adapterCommand(kimiCommand(prompt, args, e), "adapter_kimi");
    case "crush": return adapterCommand(crushCommand(prompt, args, e), "adapter_crush");
    case "hermes": return adapterCommand(hermesCommand(prompt, args, e), "adapter_hermes");
    case "junie": return adapterCommand(junieCommand(prompt, args, e), "adapter_junie");
    case "mini": return adapterCommand(miniCommand(prompt, args, e), "adapter_mini");
    case "openhands": return adapterCommand(openhandsCommand(prompt, args, e), "adapter_openhands");
    case "auggie": return adapterCommand(auggieCommand(prompt, args, e), "adapter_auggie");
    case "letta": return adapterCommand(lettaCommand(prompt, args, e), "adapter_letta");
    case "roo": return adapterCommand(rooCommand(prompt, args, e), "adapter_roo");
    case "freehand": {
      const refusal = freehandRefusal(e);
      if (refusal !== null) return (err(refusal), FREEHAND_REFUSED_RC);
      const trusted = freehandTrust(process.cwd(), e);
      if (trusted !== null) err(trusted);
      if (!args.includes("--provider")) await freehandHubSession(e);
      if (explicitFreehandResume(args)) { delete e.ORCH_RESUME_SESSION; }
      const command = freehandCommand(prompt, args, e);
      const dir = e.ORCH_JOB_DIR;
      if (dir) {
        command.transformOutput = (stdout) => {
          const result = freehandResult(stdout);
          if (result?.error_code && /^[a-z_]{1,64}$/.test(result.error_code)) {
            try { writeAtomic(join(dir, "freehand_error"), `${result.error_code}\n`); }
            catch (error) { err(`adapter_freehand: cannot record failure: ${String(error)}\n`); }
          }
          return result?.summary ?? stdout;
        };
        const live = command.liveLines;
        const capture = captureFreehandSession((session) => {
          try { writeAtomic(join(dir, "session"), `${session}\n`); }
          catch (error) { err(`adapter_freehand: cannot record session: ${String(error)}\n`); }
        });
        command.liveLines = (chunk) => {
          capture(chunk);
          return live?.(chunk) ?? [];
        };
      }
      return adapterCommand(command, "adapter_freehand");
    }
    default:
      err(`adapter_dispatch: unknown adapter "${adapter}"\n`);
      return 2;
  }
}

function configureSmartAuto(e: Env, hubRoute: boolean, profile?: SmartAutoPolicy): void {
  e.ORCH_SMART_AUTO_HUB_ROUTE = hubRoute ? "1" : "0";
  if (hubRoute && !(e.ORCH_RUN_ID && e.ORCH_NODE_ID && e.ORCH_NODE_SMART_AUTO_POLICY !== undefined)) {
    e.ORCH_NODE_SMART_AUTO_POLICY = JSON.stringify(mergeSmartAuto(profile, {}, e).policy);
  }
}

export async function dispatchWithProfile(home: string, name: string, prompt: string, args: string[], e: Env): Promise<number> {
  const r = await loadProfile(home, name, e);
  if (!r.ok) return r.rc;
  const p = r.profile;
  return adapterDispatch(p.harness, prompt, profileArgs(p, args, e), e);
}

function profileArgs(p: LoadedProfile, args: string[], e: Env): string[] {
  const explicitModel = modelArg([...p.flags, ...args]);
  if (explicitModel) delete e.PROFILE_MODEL_HUB;
  const hub = explicitModel ? isHubModel(explicitModel) : p.hubRoute || e.PROFILE_MODEL_HUB === "1";
  configureSmartAuto(e, hub, p.smartAuto);
  let model = p.model;
  const modelArgs: string[] = [];
  if (p.behavesAs) {
    e.ORCH_MODEL_BEHAVES_AS = p.behavesAs;
    e.ORCH_MODEL_SLUG = p.model;
  }
  if (p.harness === "copilot") e.ORCH_COPILOT_FREE ??= p.modelId === "copilot-free" ? "1" : "0";
  if (model !== "" && (!explicitModel || p.harness === "pi" || p.harness === "local-llm")) {
    if (p.harness === "copilot" || p.harness === "pi" || p.harness === "freehand") model = hubTierModel(model, e.ORCH_NODE_TIER ?? "");
    if (["claude", "cursor-agent", "copilot", "codex", "aider", "goose", "kilo", "cline", "antigravity", "freehand", "gemini", "grok", "droid", "qwen", "kimi", "hermes", "letta", "mini", "roo", "crush", "openhands"].includes(p.harness)) modelArgs.push("--model", model);
    else if (p.harness === "opencode") modelArgs.push("-m", model);
    else if (p.harness === "local-llm" || p.harness === "pi") e.LLM_HUB_MODEL = model;
  }
  return [...modelArgs, ...p.flags, ...args];
}

export interface Target {
  kind: "profile" | "adapter";
  name: string;
  prompt: string;
  rest: string[];
  dataPolicy?: string;
}

// parse_target: `(--profile <name> | <adapter>) <prompt|@file> [args...]`. Returns an exit code on failure.
export async function parseTarget(sub: string, args: string[]): Promise<Target | number> {
  const profile = args[0] === "--profile";
  const name = (profile ? args[1] : args[0]) ?? "";
  const raw = (profile ? args[2] : args[1]) ?? "";
  const rest = args.slice(profile ? 3 : 2);
  let dataPolicy: string | undefined;
  for (let index = 0; index < rest.length; index++) {
    if (rest[index] !== "--data-policy") continue;
    const value = rest[index + 1] ?? "";
    if (value !== "no-train" && value !== "may-train") {
      return (err(`dispatch.ts ${sub}: --data-policy must be no-train or may-train\n`), 2);
    }
    dataPolicy = value;
    rest.splice(index, 2);
    break;
  }
  if (name === "" || raw === "") return (err(`usage: dispatch.ts ${sub} (--profile <name> | <adapter>) <prompt|@file> [args...]\n`), 2);
  const prompt = await resolvePrompt(raw);
  if (prompt === null) return 1;
  return { kind: profile ? "profile" : "adapter", name, prompt, rest, dataPolicy };
}

export async function targetDispatch(t: Target, e: Env): Promise<number> {
  if (!apmEndpoint(e)) return targetDispatchInner(t, e);
  const parent = parseTraceparent(e.TRACEPARENT);
  const ctx = childOf(parent);
  const started = Date.now();
  const rc = await targetDispatchInner(t, parent ? { ...e, TRACEPARENT: formatTraceparent(ctx) } : e);
  await recordOperation(e, "orch.adapter", ctx, parent, started, Date.now(), outcomeOf(rc));
  return rc;
}

async function targetDispatchInner(t: Target, e: Env): Promise<number> {
  if (t.dataPolicy) e.ORCH_TASK_DATA_POLICY = t.dataPolicy;
  const home = orchHome();
  return t.kind === "profile" ? dispatchWithProfile(home, t.name, t.prompt, t.rest, e) : adapterDispatch(t.name, t.prompt, t.rest, e);
}

// `run`: synchronous, stdio inherited.
export async function cmdRun(args: string[]): Promise<number> {
  const t = await parseTarget("run", args);
  if (typeof t === "number") return t;
  return targetDispatch(t, await loadEnv(orchHome()));
}

// Hidden `job-run <job-dir> <kind> <name> <prompt> [args...]`: the detached child of `start`. Its
// stdout and stderr are the job log. Writes exit_code last (128+N on a signal).
export async function cmdJobRun(args: string[]): Promise<number> {
  const [jobDir, kind, name, prompt, ...rest] = args;
  if (!jobDir || !kind || !name || prompt === undefined) return 2;
  const write = (rc: number) => {
    try {
      writeAtomic(join(jobDir, "exit_code"), String(rc));
      Bun.spawn(["bun", join(import.meta.dir, "..", "cli.ts"), "herdr", "close-ended", jobDir], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    } catch {}
  };
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    process.on(sig, () => {
      write(code);
      process.exit(code);
    });
  }
  // Self-check: the job dir and its state (exit_code absent) every 5 s. A confirmed miss is a ghost: exit 0.
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    const miss = await confirmMiss(() => selfCheckReason("job", orchHome(), jobDir, process.pid), (s) => new Promise((r) => setTimeout(r, s * 1000)));
    checking = false;
    if (miss !== null) {
      process.stderr.write(`ghost: ${miss}\n`);
      process.exit(0);
    }
  }, 5000);
  const jobEnv = await loadEnv(orchHome());
  const jobCtx = parseTraceparent(jobEnv.TRACEPARENT);
  const jobParent = jobCtx && /^[0-9a-f]{16}$/.test(jobEnv.ORCH_APM_PARENT_SPAN ?? "") ? { ...jobCtx, spanId: jobEnv.ORCH_APM_PARENT_SPAN! } : null;
  const jobStart = Date.now();
  const rc = await targetDispatch({ kind: kind as Target["kind"], name, prompt, rest }, jobEnv);
  if (jobCtx) await recordOperation(jobEnv, "orch.job", jobCtx, jobParent, jobStart, Date.now(), outcomeOf(rc));
  clearInterval(timer);
  write(rc);
  return rc;
}

// Returns true when the job was handed to a herdr pane.
async function herdrStart(jobDir: string, t: Target, e: Env): Promise<boolean> {
  if (e.ORCH_HERDR === "0" || e.ORCH_HERDR === "false" || e.ORCH_HERDR === "off") return false;
  const { startJob } = await import("./herdr.ts");
  for (const [k, v] of Object.entries(e)) if (v !== undefined && /^(ORCH_|HARNESS_ORCH_)/.test(k)) process.env[k] = v;
  return startJob(orchHome(), jobDir, [process.execPath, join(import.meta.dir, "..", "cli.ts"), "job-run", jobDir, t.kind, t.name, t.prompt, ...t.rest]);
}

// `start`: validates the profile, makes the job dir, then runs `job-run` detached (own session, unref).
export async function cmdStart(args: string[]): Promise<number> {
  const t = await parseTarget("start", args);
  if (typeof t === "number") return t;
  const home = orchHome();
  const e = await loadEnv(home);
  if (t.dataPolicy) e.ORCH_TASK_DATA_POLICY = t.dataPolicy;
  let adapter = t.name;
  let loaded: LoadedProfile | null = null;
  const probe = { ...e };
  if (t.kind === "profile") {
    const r = await loadProfile(home, t.name, probe);
    if (!r.ok) return r.rc;
    loaded = r.profile;
    adapter = loaded.harness;
  }
  const argv = loaded ? profileArgs(loaded, t.rest, probe) : t.rest;
  if (!loaded) configureSmartAuto(probe, isHubModel(modelArg(argv) || adapterModel(adapter, probe)));
  if (!await checkRoute(adapter, argv, probe)) return 2;
  const jobsHome = paths.jobs(home);
  try {
    mkdirSync(jobsHome, { recursive: true });
  } catch {
    return (err(`cmd_start: cannot create ${jobsHome}\n`), 1);
  }
  const d = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const sid = e.CLAUDE_CODE_SESSION_ID || e.OPENCODE_SESSION_ID || `pid-${process.ppid}`;
  const jobId = `${d}-${sid}-${process.pid}-${Math.floor(Math.random() * 32768)}`;
  const jobDir = join(jobsHome, jobId);
  mkdirSync(jobDir, { recursive: true });
  const w = (f: string, v: string) => writeFileSync(join(jobDir, f), v + "\n");
  w("adapter", adapter);
  const repo = process.cwd();
  const repoProbe = Bun.spawnSync(["git", "-C", repo, "rev-parse", "--show-toplevel"], { stdout: "pipe", stderr: "ignore" });
  if (repoProbe.exitCode === 0) {
    const repoRoot = repoProbe.stdout.toString().trim();
    const headProbe = Bun.spawnSync(["git", "-C", repoRoot, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "ignore" });
    if (headProbe.exitCode === 0) {
      w("repo", repoRoot);
      w("start_commit", headProbe.stdout.toString().trim());
      // Uncommitted files at dispatch, so delivery can tell this node's edits from earlier ones.
      writeStatusSnapshot(jobDir, repoRoot);
    }
  }
  if (loaded) {
    w("profile", t.name);
    w("model", loaded.model);
    w("model_id", loaded.modelId);
  }
  if (adapter === "freehand") {
    delete e.ORCH_SESSION_ID;
  } else {
    const session = e.ORCH_RESUME_SESSION || crypto.randomUUID();
    e.ORCH_SESSION_ID = session;
    w("session", session);
  }
  e.ORCH_JOB_DIR = jobDir;
  // The node binding is durable before the worker starts, so a restart finds a live job the run does not know yet.
  if (e.ORCH_BIND_NODE) w("node", e.ORCH_BIND_NODE);
  if (e.ORCH_START_ID) w("start_id", e.ORCH_START_ID);
  // The worker inherits neither the binding nor the service fence: its own dispatch commands are its own.
  // The Herdr launcher reads process.env, so clear both.
  for (const key of ["ORCH_BIND_NODE", "ORCH_START_ID", "ORCH_SERVICE_START"]) {
    delete e[key];
    delete process.env[key];
  }
  // APM: the job is a fresh child span of the caller's TRACEPARENT; the detached job-run records it.
  if (apmEndpoint(e)) {
    const apmParent = parseTraceparent(e.TRACEPARENT);
    const apmJob = childOf(apmParent);
    e.TRACEPARENT = formatTraceparent(apmJob);
    if (apmParent) e.ORCH_APM_PARENT_SPAN = apmParent.spanId; else delete e.ORCH_APM_PARENT_SPAN;
  }
  if (e.ORCH_MUTED === "1") w("muted", "1");

  if (await herdrStart(jobDir, t, e)) return (out(`${jobId}\n`), 0);

  const log = openSync(join(jobDir, "log"), "a");
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "cli.ts"), "job-run", jobDir, t.kind, t.name, t.prompt, ...t.rest], {
    env: { ...e, ORCH_DIRECT: "1" } as Record<string, string>,
    stdin: "ignore",
    stdout: log,
    stderr: log,
    detached: true,
  });
  proc.unref();
  w("pid", String(proc.pid));
  out(`${jobId}\n`);
  return 0;
}

export { setSpawnNode, spawnNode } from "./spawn-node.ts";
