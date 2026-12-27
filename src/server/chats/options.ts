import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { harnessUsage, usageRefusal } from "../../shared/profile-usage";
import { modelRunsOn } from "../../shared/types/model-pattern";

interface ModelSpec { slug?: string; harnesses?: string[]; description?: string; behaves_as?: string; cost?: string; quality?: string; tags?: string[] }
interface ProfileSpec {
  usage?: string[];
  harness?: string; model?: string; allowed_models?: string[]; enabled?: boolean; description?: string;
  flags?: string[]; env?: Record<string, string>; auth?: string[];
}
interface ProfilesDoc {
  settings?: { disabled_harnesses?: string[]; default_profile?: string; chat_roots?: string[]; harness_usage?: Record<string, string[]> };
  defaults?: { usage?: string[] };
  models?: Record<string, ModelSpec>;
  profiles?: Record<string, ProfileSpec>;
}

export interface ModelOption { id: string; label: string; slug: string; description: string; default: boolean }

export function modelName(slug: string): string {
  return slug;
}
export interface ProfileOption { name: string; description: string; enabled: boolean; configured: boolean; problem: string | null; models: ModelOption[] }
export interface HarnessOption { id: string; label: string; enabled: boolean; available: boolean; persistent: boolean; efforts: string[]; memory: "process" | "session" | "replay"; profiles: ProfileOption[] }
/** `not_for_chat` maps a profile that is left out of the pickers (limited to orch runs) to the reason, so a chat that already uses it can warn. */
export interface ChatOptions { harnesses: HarnessOption[]; default_harness: string | null; default_profile: string | null; not_for_chat: Record<string, string> }

const LABELS: Record<string, string> = {
  claude: "Claude Code", "cursor-agent": "Cursor", opencode: "opencode", "local-llm": "Local LLM", copilot: "Copilot CLI", pi: "pi", codex: "Codex", aider: "Aider", goose: "Goose", kilo: "Kilo Code", cline: "Cline", antigravity: "Antigravity", freehand: "Freehand", gemini: "Gemini CLI", amp: "Amp", grok: "Grok Build", dsh: "DeepSeek Harness", droid: "Factory Droid", qwen: "Qwen Code", kimi: "Kimi Code", crush: "Crush", hermes: "Hermes", junie: "Junie", mini: "mini-swe-agent", openhands: "OpenHands", auggie: "Auggie", letta: "Letta Code", roo: "Roo Code",
};
const BINARY: Record<string, string> = { claude: "claude", "cursor-agent": "cursor-agent", opencode: "opencode", copilot: "copilot", pi: "pi", codex: "codex", aider: "aider", goose: "goose", kilo: "kilo", cline: "cline", antigravity: "agy", freehand: "freehand", gemini: "gemini", amp: "amp", grok: "grok", dsh: "dsh", droid: "droid", qwen: "qwen", kimi: "kimi", crush: "crush", hermes: "hermes", junie: "junie", mini: "mini", openhands: "openhands", auggie: "auggie", letta: "letta", roo: "roo", "local-llm": "curl" };
/** How a chat keeps its memory: one live process, a harness session resumed per message, or the history replayed in the prompt. */
export const MEMORY: Readonly<Record<string, "process" | "session" | "replay">> = {
  claude: "process", copilot: "session", pi: "session", "cursor-agent": "session", opencode: "session", codex: "session", aider: "replay", goose: "replay", kilo: "replay", cline: "replay", antigravity: "replay", freehand: "session", gemini: "replay", amp: "replay", grok: "replay", dsh: "replay", droid: "replay", qwen: "replay", kimi: "replay", crush: "replay", hermes: "replay", junie: "replay", mini: "replay", openhands: "replay", auggie: "replay", letta: "replay", roo: "replay", "local-llm": "replay",
};
/**
 * Effort levels a harness can be asked for, and how each takes them (verified with `--help`):
 * claude `--effort <level>` (low, medium, high, xhigh, max); opencode `-m provider/model#variant`.
 * copilot has `--reasoning-effort`, but its chat turns run through dispatch.ts, which has no such pass-through; the others have no flag.
 */
export const EFFORTS: Readonly<Record<string, readonly string[]>> = { claude: ["low", "medium", "high", "max"], opencode: ["low", "medium", "high", "max"], codex: ["low", "medium", "high", "max"] };
/** Install folders a harness's installer uses that a supervisor's minimal PATH often lacks (opencode installs to ~/.opencode/bin). */
const EXTRA_BIN_DIRS: Readonly<Record<string, string>> = { opencode: join(".opencode", "bin") };

/** True when the harness binary is on PATH or in its installer's own folder, the same places the chat session looks. */
export function harnessAvailable(id: string): boolean {
  const bin = (id === "claude" ? process.env.ORCH_CHAT_CLAUDE_BIN : undefined) ?? BINARY[id] ?? id;
  if (Bun.which(bin) !== null) {
    return true;
  }
  const extra = EXTRA_BIN_DIRS[id];
  return extra !== undefined && existsSync(join(process.env.HOME ?? "", extra, bin));
}
export const PERSISTENT_HARNESSES: ReadonlySet<string> = new Set(["claude"]);

export function readProfiles(home: string): ProfilesDoc {
  try {
    return JSON.parse(readFileSync(join(home, "profiles.json"), "utf8")) as ProfilesDoc;
  } catch {
    return {};
  }
}

/** Same rule as `model_allowed` in core/adapters/routing.ts: an exact catalog id or slug, or a `prefix*` pattern. */
function matches(id: string, slug: string, entry: string): boolean {
  if (entry.endsWith("*")) {
    const pre = entry.slice(0, -1);
    return pre === "" || id.startsWith(pre) || slug.startsWith(pre);
  }
  return entry === id || entry === slug;
}

/**
 * Why a chat cannot run a model, or null. `dispatch.ts model sync-hub` tags a hub model the hub does not list
 * ("hub-unserved"), and opencode needs a `provider/model` slug.
 */
export function chatModelUnusable(harness: string, spec: ModelSpec, slug: string): string | null {
  if ((spec.tags ?? []).includes("hub-unserved")) {
    return "llm-hub does not serve it";
  }
  if (harness === "opencode" && !slug.includes("/")) {
    return "opencode needs a provider/model slug";
  }
  return null;
}

function modelsOf(doc: ProfilesDoc, profile: ProfileSpec, use: "chat" | "runs" = "runs"): ModelOption[] {
  const allowed = profile.allowed_models ?? [];
  const out: ModelOption[] = [];
  for (const [id, spec] of Object.entries(doc.models ?? {})) {
    const slug = spec.slug ?? id;
    if (!modelRunsOn(spec, profile.harness ?? "")) {
      continue;
    }
    if (allowed.length > 0 && !allowed.some((entry) => matches(id, slug, entry))) {
      continue;
    }
    if (use === "chat" && chatModelUnusable(profile.harness ?? "", spec, slug) !== null) {
      continue;
    }
    out.push({ id, label: modelName(slug), slug, description: spec.description ?? "", default: id === profile.model });
  }
  return out;
}

/** Variables a profile's `${NAME}` references read: the process env, then `<home>/env` for names the process left unset. */
export function profileEnvSource(home: string, modelSlug: string): Record<string, string | undefined> {
  const vars: Record<string, string | undefined> = { ...process.env };
  const file = join(home, "env");
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const at = line.indexOf("=");
      const name = at > 0 ? line.slice(0, at) : "";
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !(name in vars)) {
        vars[name] = line.slice(at + 1);
      }
    }
  }
  const base = (vars.LLM_HUB_URL ?? "").replace(/\/+$/, "").replace(/\/v1$/, "");
  if (base !== "" && vars.LLM_HUB_V1_URL === undefined) {
    vars.LLM_HUB_V1_URL = `${base}/v1`;
  }
  vars.PROFILE_MODEL = modelSlug;
  return vars;
}

function problemOf(profile: ProfileSpec, vars: Record<string, string | undefined>): string | null {
  for (const name of profile.auth ?? []) {
    if (!vars[name]) {
      return `required auth env var ${name} is not set`;
    }
  }
  for (const [key, value] of Object.entries(profile.env ?? {})) {
    const ref = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)?.[1];
    if (ref !== undefined && !vars[ref]) {
      return `env ${key} references unset \${${ref}}`;
    }
  }
  return null;
}

export function buildOptions(home: string, harnessIds: readonly string[], use: "chat" | "runs" = "chat"): ChatOptions {
  const doc = readProfiles(home);
  const disabled = new Set(doc.settings?.disabled_harnesses ?? []);
  const entries = Object.entries(doc.profiles ?? {});
  const notForChat: Record<string, string> = {};
  for (const [name] of entries) {
    const why = usageRefusal(doc, name, use);
    if (why !== null) {
      notForChat[name] = why;
    }
  }
  const harnesses: HarnessOption[] = harnessIds.map((id) => {
    const enabled = !disabled.has(id);
    const profiles = entries.filter(([name, p]) => p.harness === id && notForChat[name] === undefined).map(([name, p]): ProfileOption => {
      const models = modelsOf(doc, p, use);
      const problem = problemOf(p, profileEnvSource(home, models.find((m) => m.default)?.slug ?? ""));
      return {
        name, description: p.description ?? "", enabled: enabled && p.enabled !== false, configured: problem === null, problem, models,
      };
    });
    return { id, label: LABELS[id] ?? id, enabled, available: harnessAvailable(id), persistent: PERSISTENT_HARNESSES.has(id), efforts: [...(EFFORTS[id] ?? [])], memory: MEMORY[id] ?? "replay", profiles };
  }).filter((h) => harnessUsage(doc, h.id).includes(use));
  const given = doc.settings?.default_profile ?? null;
  const def = given !== null && notForChat[given] === undefined ? given : null;
  const defHarness = def === null ? null : (doc.profiles?.[def]?.harness ?? null);
  return { harnesses, default_harness: defHarness, default_profile: defHarness === null ? null : def, not_for_chat: notForChat };
}

/** The reason a profile cannot start or move a chat (limited to orch runs by its profile or harness), or null. Unknown profiles pass: the launch check names them. */
export function chatUsageRefusal(home: string, profileName: string): string | null {
  return usageRefusal(readProfiles(home), profileName, "chat");
}

/** True when settings turn the harness off for chats: disabled, or limited to orch runs. */
export function harnessOffForChat(home: string, harness: string): boolean {
  const doc = readProfiles(home);
  return harness !== "" && ((doc.settings?.disabled_harnesses ?? []).includes(harness) || !harnessUsage(doc, harness).includes("chat"));
}

/** Where a chat moves when its harness is off: the default profile when usable, else the first usable one. */
export function fallbackSelection(options: ChatOptions): { harness: string; profile: string } | null {
  const usable = options.harnesses
    .filter((h) => h.enabled && h.available)
    .flatMap((h) => h.profiles.filter((p) => p.enabled && p.configured).map((p) => ({ harness: h.id, profile: p.name })));
  return usable.find((u) => u.profile === options.default_profile) ?? usable[0] ?? null;
}

export interface Launch {
  harness: string;
  modelSlug: string;
  behavesAs: string;
  flags: string[];
  env: Record<string, string>;
}

export type Resolved = { ok: true; launch: Launch } | { ok: false; error: string };

/**
 * The checks every create/send/config change applies, and the spawn parameters on success: harness
 * and profile enabled, the model inside the profile's allowed list, and every `${VAR}` set.
 */
export function resolveLaunch(home: string, harness: string, profileName: string, modelId: string | null): Resolved {
  const doc = readProfiles(home);
  const profile = doc.profiles?.[profileName];
  if (profile === undefined) {
    return { ok: false, error: `unknown profile "${profileName}"` };
  }
  if (profile.harness !== harness) {
    return { ok: false, error: `profile "${profileName}" belongs to harness "${profile.harness ?? "?"}", not "${harness}"` };
  }
  if ((doc.settings?.disabled_harnesses ?? []).includes(harness)) {
    return { ok: false, error: `harness "${harness}" is disabled (settings.disabled_harnesses)` };
  }
  if (profile.enabled === false) {
    return { ok: false, error: `profile "${profileName}" is disabled` };
  }
  const models = modelsOf(doc, profile);
  let chosen: ModelOption | undefined;
  if (modelId !== null) {
    chosen = models.find((m) => m.id === modelId);
    if (chosen === undefined) {
      return { ok: false, error: `model "${modelId}" is not allowed for profile "${profileName}"` };
    }
  } else {
    chosen = models.find((m) => m.default);
  }
  const slug = chosen?.slug ?? "";
  const spec = chosen === undefined ? undefined : doc.models?.[chosen.id];
  const unusable = spec === undefined ? null : chatModelUnusable(harness, spec, slug);
  if (unusable !== null) {
    return { ok: false, error: `model "${chosen?.id ?? ""}" cannot run in a chat: ${unusable}` };
  }
  const vars = profileEnvSource(home, slug);
  const problem = problemOf(profile, vars);
  if (problem !== null) {
    return { ok: false, error: `profile "${profileName}": ${problem}` };
  }
  // Like dispatch.ts (orch_load_env_file + llm_hub_derive_v1_url), the agent also gets the `<home>/env`
  // names and LLM_HUB_V1_URL the server process lacks: a profile can reference them inside a value
  // (opencode's `{env:LLM_HUB_V1_URL}` in OPENCODE_CONFIG_CONTENT), not only as a whole `${VAR}`.
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (key !== "PROFILE_MODEL" && value !== undefined && process.env[key] === undefined) {
      env[key] = value;
    }
  }
  for (const [key, value] of Object.entries(profile.env ?? {})) {
    const ref = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)?.[1];
    env[key] = ref === undefined ? value : (vars[ref] as string);
  }
  const behavesAs = chosen === undefined ? "" : (doc.models?.[chosen.id]?.behaves_as ?? "");
  // The installed opencode service auto-loads llm-hub's provider and model catalog. Avoid embedding the
  // full catalog in every profile: hub/<id> maps to the service provider llm-hub/hub/<id>. Profiles with
  // an explicit OPENCODE_CONFIG_CONTENT keep their inline provider/model reference unchanged.
  const modelSlug = harness === "opencode" && env.OPENCODE_CONFIG_CONTENT === undefined
    && (slug.startsWith("hub/") || slug.startsWith("local/") || (chosen !== undefined && (doc.models?.[chosen.id]?.tags?.includes("hub") ?? false)))
    ? `llm-hub/${slug}`
    : slug;
  return { ok: true, launch: { harness, modelSlug, behavesAs, flags: profile.flags ?? [], env } };
}

/**
 * The fix to suggest after a refused selection. When the chat's own harness is usable, the problem is its profile or model, so
 * point at a usable profile (or that profile's default model) of the same harness. Otherwise " Switch to <harness> (profile <p>)"
 * for the first enabled, installed harness with a usable profile, other than `current`.
 */
export function alternativeHint(options: ChatOptions, current: string, currentProfile: string = ""): string {
  const same = options.harnesses.find((h) => h.id === current && h.enabled && h.available);
  const usable = same?.profiles.filter((p) => p.enabled && p.configured) ?? [];
  const keep = usable.find((p) => p.name === currentProfile);
  if (keep !== undefined) {
    const model = keep.models.find((m) => m.default) ?? keep.models[0];
    if (model !== undefined) {
      return `. Pick model ${model.id} for profile ${keep.name} in the composer and send again.`;
    }
  } else if (usable[0] !== undefined) {
    return `. Switch to profile ${usable[0].name} of ${current} in the composer and send again.`;
  }
  for (const h of options.harnesses) {
    const profile = h.profiles.find((p) => p.enabled && p.configured);
    if (h.id !== current && h.enabled && h.available && profile !== undefined) {
      return `. Switch to ${h.id} (profile ${profile.name}) in the composer and send again.`;
    }
  }
  return ". No other harness is enabled and installed; enable one on the Harnesses page.";
}
