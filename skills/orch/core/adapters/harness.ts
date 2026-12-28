// Harness registry and live availability probes. Ported from lib/adapters/harness.sh. Bun built-ins only.
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { orchHome, paths } from "../state/home.ts";
import { nowIso } from "../state/clock.ts";
import { OrchLock } from "../state/lock.ts";
import { activeHarness, effectiveHarness, readCatalog } from "./routing.ts";
import { profilesCommit } from "../state/profiles.ts";
import { USAGE_CHOICES, harnessUsage, usageFromChoice, type Use, type UsageChoice } from "../../../../src/shared/profile-usage.ts";

export const HARNESS_LIST_USAGE = "dispatch.ts harness list [--json] | set-usage <id> chat|runs|both | use <id>|none | status [--json]";
const HARNESS_SET_USAGE_USAGE = "dispatch.ts harness set-usage <id> chat|runs|both";
const HARNESS_IDS = "claude cursor-agent opencode local-llm copilot pi codex aider goose kilo cline antigravity freehand kiro devin ccode gemini amp grok dsh droid qwen kimi crush hermes junie mini openhands auggie letta roo".split(" ");
const DETECTED_CLI_IDS: string[] = [];
type Env = Record<string, string | undefined>;

export function harnessBinDirs(e: Env = process.env): string[] {
  if (e.ORCH_BIN_DIRS !== undefined) return e.ORCH_BIN_DIRS.split(":");
  const h = e.HOME ?? homedir();
  return [`${h}/.local/bin`, `${h}/bin`, `${h}/.cargo/bin`, `${h}/.bun/bin`, `${h}/.opencode/bin`, "/opt/homebrew/bin", "/usr/local/bin"];
}

function isExec(f: string): boolean {
  try {
    accessSync(f, constants.X_OK);
    return statSync(f).isFile();
  } catch {
    return false;
  }
}

// PATH first, then the common install dirs (a supervisor starts with a minimal PATH).
export function harnessFindBinary(name: string, e: Env = process.env): string | null {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  const dirs = [...(e.PATH ?? e.Path ?? "").split(delimiter), ...harnessBinDirs(e)];
  for (const d of dirs) for (const x of exts) if (d !== "" && isExec(join(d, name + x))) return join(d, name + x);
  return null;
}

const META: Record<string, { kind: string; binary: string | null; wired: boolean; description: string; needs: string[] }> = {
  claude: { kind: "cli", binary: "claude", wired: true, description: "Anthropic Claude Code CLI (headless -p).", needs: [] },
  "cursor-agent": { kind: "cli", binary: "cursor-agent", wired: true, description: "Cursor agent CLI for in-editor tasks.", needs: ["CURSOR_API_KEY on profile"] },
  opencode: { kind: "cli", binary: "opencode", wired: true, description: "OpenCode CLI agent loop.", needs: [] },
  "local-llm": { kind: "http", binary: null, wired: true, description: "OpenAI-compatible HTTP chat API via curl.", needs: ["LLM_HUB_URL"] },
  copilot: { kind: "cli", binary: "copilot", wired: true, description: "GitHub Copilot CLI (headless -p).", needs: [] },
  pi: { kind: "cli", binary: "pi", wired: true, description: "pi coding agent CLI, headless against llm-hub.", needs: ["LLM_HUB_URL"] },
  codex: { kind: "cli", binary: "codex", wired: true, description: "OpenAI Codex CLI.", needs: [] },
  aider: { kind: "cli", binary: "aider", wired: true, description: "Aider pair-programming CLI.", needs: [] },
  goose: { kind: "cli", binary: "goose", wired: true, description: "Block Goose coding agent.", needs: [] },
  kilo: { kind: "cli", binary: "kilo", wired: true, description: "Kilo Code CLI coding agent.", needs: [] },
  cline: { kind: "cli", binary: "cline", wired: true, description: "Cline CLI coding agent.", needs: [] },
  antigravity: { kind: "cli", binary: "agy", wired: true, description: "Google Antigravity CLI coding agent.", needs: [] },
  freehand: { kind: "cli", binary: "freehand", wired: true, description: "Microsoft Freehand: one bash tool, no sandbox. Frontier models only; runs only inside a container (ORCH_FREEHAND_CONTAINER=1).", needs: [] },
  kiro: { kind: "cli", binary: "kiro-cli", wired: true, description: "Amazon Kiro CLI (headless chat --no-interactive), opt-in external agent.", needs: [] },
  devin: { kind: "cli", binary: "devin", wired: true, description: "Devin CLI (headless -p), opt-in external agent.", needs: [] },
  ccode: { kind: "cli", binary: "ccode", wired: true, description: "CCode CLI (headless -p), opt-in external agent.", needs: ["CCODE_API_KEY and settings.json"] },
  gemini: { kind: "cli", binary: "gemini", wired: true, description: "Google Gemini CLI (headless -p --output-format json).", needs: [] },
  amp: { kind: "cli", binary: "amp", wired: true, description: "Amp CLI (execute mode -x --stream-json). Amp server only, no custom endpoint.", needs: ["AMP_API_KEY or amp login"] },
  grok: { kind: "cli", binary: "grok", wired: true, description: "Grok Build CLI (headless -p --output-format json), any OpenAI-compatible endpoint.", needs: [] },
  dsh: { kind: "cli", binary: "dsh", wired: true, description: "DeepSeek Harness (headless profile, --json events).", needs: ["DEEPSEEK_API_KEY or LLM_HUB_V1_URL"] },
  droid: { kind: "cli", binary: "droid", wired: true, description: "Factory Droid (droid exec -o json), custom models via ~/.factory/settings.json.", needs: ["FACTORY_API_KEY or BYOK customModels"] },
  qwen: { kind: "cli", binary: "qwen", wired: true, description: "Qwen Code (headless -p --output-format json), OpenAI-compatible endpoint by env.", needs: [] },
  kimi: { kind: "cli", binary: "kimi", wired: true, description: "Kimi Code CLI (headless -p stream-json), endpoint by KIMI_MODEL_* env.", needs: [] },
  crush: { kind: "cli", binary: "crush", wired: true, description: "Crush (crush run), providers via crush config.", needs: [] },
  hermes: { kind: "cli", binary: "hermes", wired: true, description: "Hermes Agent (chat -q --oneshot), provider in ~/.hermes/config.yaml.", needs: [] },
  junie: { kind: "cli", binary: "junie", wired: true, description: "JetBrains Junie CLI (--task), custom model profile in ~/.junie/models.", needs: ["JUNIE_API_KEY or login"] },
  mini: { kind: "cli", binary: "mini", wired: true, description: "mini-swe-agent (mini -t -y), endpoint via litellm env.", needs: [] },
  openhands: { kind: "cli", binary: "openhands", wired: true, description: "OpenHands CLI (--headless --json). Upstream says it is no longer maintained.", needs: [] },
  auggie: { kind: "cli", binary: "auggie", wired: true, description: "Augment Auggie (--print). Augment account only, no custom endpoint found.", needs: ["Augment login"] },
  letta: { kind: "cli", binary: "letta", wired: true, description: "Letta Code (-p --output-format json).", needs: ["Letta login or --backend local"] },
  roo: { kind: "cli", binary: "roo", wired: true, description: "Roo Code CLI (--print). Fixed provider list, no custom endpoint.", needs: ["provider API key"] },
};

const HINTS: Record<string, string> = {
  claude: "install the claude CLI (often ~/.local/bin/claude)",
  "cursor-agent": "install cursor-agent (often ~/.local/bin/cursor-agent)",
  opencode: "install opencode and ensure it is on PATH",
  copilot: "install the GitHub Copilot CLI (often ~/.local/bin/copilot)",
  kiro: "install the Kiro CLI (kiro-cli) and sign in with kiro-cli login",
  devin: "install the Devin CLI (devin) and sign in with devin auth login",
  ccode: "npm i -g @ccode-si/cli and add an API key in ~/.ccode/settings.json",
  pi: "install the pi coding agent CLI (often ~/.bun/bin/pi)",
  codex: "install the codex CLI and ensure it is on PATH",
  aider: "install aider and ensure it is on PATH",
  goose: "install the goose CLI and ensure it is on PATH",
  kilo: "install the Kilo CLI and ensure it is on PATH",
  cline: "install the Cline CLI and ensure it is on PATH",
  freehand: "install Freehand with `uv tool install freehand-ai` (Python 3.10+), and run it only inside a container",
  antigravity: "install the Antigravity CLI as agy, authenticate interactively, and ensure it is on PATH",
  gemini: "install the Gemini CLI (npm i -g @google/gemini-cli) and sign in",
  amp: "install the Amp CLI (curl -fsSL https://ampcode.com/install.sh | bash) and set AMP_API_KEY or run amp login",
  grok: "install the Grok Build CLI (grok) from github.com/xai-org/grok-build and run grok login",
  dsh: "install DeepSeek Harness (npm i -g @deepseek-ai/dsh, or npx @deepseek-ai/dsh) and set DEEPSEEK_API_KEY",
  droid: "npm i -g droid (or brew), then configure customModels or log in",
  qwen: "npm i -g @qwen-code/qwen-code",
  kimi: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
  crush: "npm i -g @charmland/crush",
  hermes: "install Hermes Agent (hermes-agent.nousresearch.com)",
  junie: "curl -fsSL https://junie.jetbrains.com/install.sh | bash",
  mini: "pip install mini-swe-agent",
  openhands: "uv tool install openhands --python 3.12",
  auggie: "npm i -g @augmentcode/auggie",
  letta: "npm i -g @letta-ai/letta-code",
  roo: "curl -fsSL https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/apps/cli/install.sh | sh",
  "local-llm": "set LLM_HUB_URL to an OpenAI-compatible /chat/completions base URL",
};

/** Live availability of a harness id: true/false for a known id, null for an id the registry does not probe. */
export function harnessAvailable(id: string, e: Env = process.env): boolean | null {
  return id === "local-llm" || META[id] ? probeAvailable(id, e) : null;
}

function probeAvailable(id: string, e: Env): boolean {
  if (id === "local-llm") return !!e.LLM_HUB_URL;
  const binary = META[id]?.binary;
  return binary !== null && binary !== undefined ? harnessFindBinary(binary, e) !== null : false;
}

export async function harnessListJson(e: Env = process.env): Promise<any> {
  const cat = await readCatalog(paths.profiles(orchHome())).catch(() => ({}) as any);
  const disabled: string[] = cat.settings?.disabled_harnesses ?? [];
  const ids = [...HARNESS_IDS, ...DETECTED_CLI_IDS];
  return {
    probed_at: nowIso(),
    active_harness: activeHarness(cat) || null,
    harnesses: ids.map((id) => {
      const m = META[id]!;
      const available = probeAvailable(id, e);
      return {
        id,
        kind: m.kind,
        binary: m.binary,
        wired: m.wired,
        description: m.description,
        needs: m.needs,
        enabled: m.wired ? !disabled.includes(id) : true,
        usage: harnessUsage(cat, id),
        available,
        reason: available ? "" : (HINTS[id] ?? "unknown harness"),
      };
    }),
  };
}

// harness list is slow in bash (it probes every CLI), so one at a time; a caller that arrives meanwhile
// gets the last finished answer, or exit 75 when there is none.
export async function harnessList(args: string[]): Promise<number> {
  let json = false;
  for (const a of args) {
    if (a === "--json") json = true;
    else return (process.stderr.write(`harness list: unknown argument ${a}\n`), 2);
  }
  const home = orchHome();
  const lastFile = join(paths.locks(home), "harness-list.last");
  const lock = new OrchLock(home, "harness-list");
  if (!(await lock.acquire())) {
    const last = await Bun.file(lastFile).text().catch(() => "");
    if (last !== "") return (process.stdout.write(last), 0);
    return (process.stderr.write("harness list: another probe is running\n"), 75);
  }
  try {
    const data = await harnessListJson();
    const text = json
      ? JSON.stringify(data, null, 2) + "\n"
      : data.harnesses.map((h: any) => [h.id, h.kind, h.available ? "ok" : "missing", h.enabled ? "on" : "off"].join("\t") + "\n").join("");
    await Bun.write(lastFile, text);
    process.stdout.write(text);
    return 0;
  } finally {
    await lock.release();
  }
}

export async function harnessSetUsage(args: string[]): Promise<number> {
  const [id = "", choice = ""] = args;
  if (id === "" || !(USAGE_CHOICES as readonly string[]).includes(choice)) return (process.stderr.write(`usage: ${HARNESS_SET_USAGE_USAGE}\n`), 2);
  if (!HARNESS_IDS.includes(id)) return (process.stderr.write(`harness ${id}: unknown harness. Available: ${HARNESS_IDS.join(", ")}\n`), 2);
  const home = orchHome();
  const file = paths.profiles(home);
  const doc: any = await Bun.file(file).json();
  doc.settings ??= {};
  const map: Record<string, Use[]> = { ...(doc.settings.harness_usage ?? {}) };
  if (choice === "both") delete map[id];
  else map[id] = usageFromChoice(choice as UsageChoice);
  if (Object.keys(map).length === 0) delete doc.settings.harness_usage;
  else doc.settings.harness_usage = map;
  profilesCommit(home, doc);
  process.stdout.write(`harness ${id}: usage = ${choice}\n`);
  return 0;
}

/** The swap state: settings.active_harness and, per profile, the harness it runs on now. */
export function harnessStatusJson(cat: any): any {
  const disabled: string[] = cat.settings?.disabled_harnesses ?? [];
  const active = activeHarness(cat);
  const profiles = Object.entries<any>(cat.profiles ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([name, p]) => {
    const harness = effectiveHarness(cat, p);
    return { name, preferred: String(p.harness ?? ""), harness, pinned: p.harness_pin === true, runnable: p.enabled !== false && !disabled.includes(harness) };
  });
  return { active_harness: active || null, active_disabled: active !== "" && disabled.includes(active), disabled_harnesses: disabled, profiles };
}

export async function harnessStatus(args: string[]): Promise<number> {
  const json = args.includes("--json");
  const bad = args.find((a) => a !== "--json");
  if (bad) return (process.stderr.write(`harness status: unknown argument ${bad}\n`), 2);
  const cat = await readCatalog(paths.profiles(orchHome())).catch(() => ({}) as any);
  const st = harnessStatusJson(cat);
  if (json) return (process.stdout.write(JSON.stringify(st, null, 2) + "\n"), 0);
  const lines = [`active_harness: ${st.active_harness ?? "none (each profile uses its own harness)"}${st.active_disabled ? " (DISABLED: enable it)" : ""}`];
  for (const p of st.profiles) lines.push(`${p.name}\t${p.harness}${p.harness !== p.preferred ? ` (was ${p.preferred})` : ""}${p.pinned ? "\tpinned" : ""}\t${p.runnable ? "ok" : "off"}`);
  process.stdout.write(lines.join("\n") + "\n");
  return 0;
}

/** `harness use <id>|none`: set or clear settings.active_harness. The harness must be wired and not disabled. */
export async function harnessUse(args: string[]): Promise<number> {
  const [id = ""] = args;
  if (id === "" || args.length > 1) return (process.stderr.write("usage: dispatch.ts harness use <id>|none\n"), 2);
  const home = orchHome();
  const doc: any = await Bun.file(paths.profiles(home)).json();
  doc.settings ??= {};
  if (id === "none") {
    delete doc.settings.active_harness;
    profilesCommit(home, doc);
    process.stdout.write("active_harness: none (each profile uses its own harness)\n");
    return 0;
  }
  if (!HARNESS_IDS.includes(id) || !META[id]?.wired) return (process.stderr.write(`harness ${id}: unknown or not wired. Available: ${HARNESS_IDS.filter((h) => META[h]?.wired).join(", ")}\n`), 2);
  if ((doc.settings.disabled_harnesses ?? []).includes(id)) return (process.stderr.write(`harness ${id}: is disabled (settings.disabled_harnesses); enable it on the Harnesses page first\n`), 2);
  doc.settings.active_harness = id;
  profilesCommit(home, doc);
  process.stdout.write(`active_harness: ${id} (every profile without harness_pin now runs on ${id})\n`);
  return 0;
}

export async function cmdHarness(args: string[]): Promise<number> {
  if (args[0] === "list") return harnessList(args.slice(1));
  if (args[0] === "use") return harnessUse(args.slice(1));
  if (args[0] === "status") return harnessStatus(args.slice(1));
  if (args[0] === "set-usage") return harnessSetUsage(args.slice(1));
  process.stderr.write(`usage: ${HARNESS_LIST_USAGE}\n`);
  return 2;
}
