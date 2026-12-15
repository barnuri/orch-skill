import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

/**
 * Batch-2 headless adapters (docs read 2026-12-15; sources and per-harness status in docs/harness-support.md).
 *   droid     Factory Droid     `droid exec -o json --auto high`            JSON {result, session_id}; resume -s
 *   qwen      Qwen Code         `qwen -p --output-format json -y`           event array, last {type:result,result,session_id}; resume --resume
 *   kimi      Kimi Code         `kimi -p --output-format stream-json`       JSONL, last assistant line without tool_calls; resume -S
 *   crush     Crush             `crush run -q -y`                           plain text; resume -s
 *   hermes    Hermes Agent      `hermes chat -q --oneshot --yolo`           plain text; resume --resume
 *   junie     Junie CLI         `junie --task --trust-project`              plain text; resume --session-id
 *   mini      mini-swe-agent    `mini -t -y`                                plain text, no resume
 *   openhands OpenHands CLI     `openhands --headless --json -t`            JSONL events (raw); resume --resume
 *   auggie    Augment Auggie    `auggie --print`                            plain text; resume --session
 *   letta     Letta Code        `letta -p --output-format json --yolo`      {result, conversation_id}; resume --conversation
 *   roo       Roo Code CLI      `roo --print --output-format json`          raw output (shape undocumented); no hub endpoint
 * Hub route by env (the hub's /v1 URL and key): qwen (OPENAI_*), kimi (KIMI_MODEL_*), openhands (LLM_* + --override-with-envs), mini (OPENAI_*).
 * The others read a config file that `llm-hub setup` or the user writes, so the run uses their native login.
 */
type Json = Record<string, any>;

function jsonLines(stdout: string): Json[] {
  const t = stdout.trim();
  if (t.startsWith("[")) { try { const v = JSON.parse(t); if (Array.isArray(v)) return v.filter((x) => x && typeof x === "object"); } catch {} }
  const out: Json[] = [];
  for (const line of t.split("\n")) { try { const v = JSON.parse(line); if (v && typeof v === "object") out.push(v); } catch {} }
  return out;
}

/** Renames `--model` to the harness's own flag. */
function modelFlag(args: string[], flag: string): string[] { return args.map((a) => (a === "--model" ? flag : a)); }
function dropModel(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) { if (args[i] === "--model" && i + 1 < args.length) { i++; continue; } out.push(args[i]!); }
  return out;
}
function modelOf(args: string[]): string {
  const i = args.indexOf("--model");
  return i >= 0 && args[i + 1] ? args[i + 1]! : "";
}
function resumeArgs(env: Env, flag: string, args: string[]): string[] {
  return env.ORCH_RESUME_SESSION && !args.includes(flag) ? [flag, env.ORCH_RESUME_SESSION] : [];
}
function hubKey(env: Env): string { return env.LLM_HUB_KEY || "llm-hub"; }

export function droidCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "droid",
    argv: ["exec", "-o", "json", "--auto", "high", ...resumeArgs(env, "-s", args), ...modelFlag(args, "-m"), prompt],
    env, capture: true,
    transformOutput: (s) => { const o = jsonLines(s).reverse().find((e) => "result" in e); return o ? String(o.result ?? "") : s; },
    errorOnOutput: (s) => jsonLines(s).some((e) => e.is_error === true || e.type === "error"),
  };
}

export function qwenCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  if (env.LLM_HUB_V1_URL && !env.OPENAI_BASE_URL) {
    env.OPENAI_BASE_URL = env.LLM_HUB_V1_URL;
    env.OPENAI_API_KEY ||= hubKey(env);
    const m = modelOf(args);
    env.OPENAI_MODEL ||= m || "hub/smart-auto-balance";
  }
  return {
    binary: "qwen",
    argv: ["-p", prompt, "--output-format", "json", "-y", ...resumeArgs(env, "--resume", args), ...args],
    env, capture: true,
    transformOutput: (s) => { const r = jsonLines(s).reverse().find((e) => e.type === "result"); return r ? String(r.result ?? "") : s; },
    errorOnOutput: (s) => jsonLines(s).some((e) => e.type === "result" && e.is_error === true),
  };
}

export function kimiCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  if (env.LLM_HUB_V1_URL && !env.KIMI_MODEL_BASE_URL) {
    env.KIMI_MODEL_BASE_URL = env.LLM_HUB_V1_URL;
    env.KIMI_MODEL_API_KEY ||= hubKey(env);
    env.KIMI_MODEL_PROVIDER_TYPE ||= "openai";
    env.KIMI_MODEL_NAME ||= modelOf(args) || "hub/smart-auto-balance";
  }
  return {
    binary: "kimi",
    argv: ["-p", prompt, "--output-format", "stream-json", ...resumeArgs(env, "-S", args), ...(env.LLM_HUB_V1_URL ? dropModel(args) : modelFlag(args, "-m"))],
    env, capture: true,
    transformOutput: (s) => {
      const last = jsonLines(s).reverse().find((e) => e.role === "assistant" && !(e.tool_calls?.length));
      const c = last?.content;
      return typeof c === "string" ? c : Array.isArray(c) ? c.map((p: any) => p?.text ?? "").join("") : s;
    },
  };
}

export function crushCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return { binary: "crush", argv: ["run", "-q", "-y", ...resumeArgs(env, "-s", args), ...modelFlag(args, "-m"), prompt], env };
}

export function hermesCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return { binary: "hermes", argv: ["chat", "-q", prompt, "--oneshot", "--yolo", ...resumeArgs(env, "--resume", args), ...args], env };
}

export function junieCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return { binary: "junie", argv: ["--task", prompt, "--trust-project", ...resumeArgs(env, "--session-id", args), ...dropModel(args)], env };
}

export function miniCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  if (env.LLM_HUB_V1_URL && !env.OPENAI_API_BASE) {
    env.OPENAI_API_BASE = env.LLM_HUB_V1_URL;
    env.OPENAI_API_KEY ||= hubKey(env);
    const m = modelOf(args);
    env.MSWEA_MODEL_NAME ||= `openai/${m || "hub/smart-auto-balance"}`;
  }
  return { binary: "mini", argv: ["-t", prompt, "-y", ...(env.LLM_HUB_V1_URL ? dropModel(args) : modelFlag(args, "-m"))], env };
}

export function openhandsCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  const extra: string[] = [];
  if (env.LLM_HUB_V1_URL && !env.LLM_BASE_URL) {
    env.LLM_BASE_URL = env.LLM_HUB_V1_URL;
    env.LLM_API_KEY ||= hubKey(env);
    env.LLM_MODEL ||= `openai/${modelOf(args) || "hub/smart-auto-balance"}`;
    extra.push("--override-with-envs");
  }
  return { binary: "openhands", argv: ["--headless", "--json", ...extra, ...resumeArgs(env, "--resume", args), ...dropModel(args), "-t", prompt], env };
}

export function auggieCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return { binary: "auggie", argv: ["--print", prompt, ...resumeArgs(env, "--session", args), ...args], env };
}

export function lettaCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "letta",
    argv: ["-p", prompt, "--output-format", "json", "--yolo", ...resumeArgs(env, "--conversation", args), ...args],
    env, capture: true,
    transformOutput: (s) => { const r = jsonLines(s).reverse().find((e) => e.type === "result"); return r ? String(r.result ?? "") : s; },
  };
}

export function rooCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return { binary: "roo", argv: ["--print", "--output-format", "json", ...modelFlag(args, "-m"), prompt], env };
}

export const BATCH2_IDS = ["droid", "qwen", "kimi", "crush", "hermes", "junie", "mini", "openhands", "auggie", "letta", "roo"] as const;
