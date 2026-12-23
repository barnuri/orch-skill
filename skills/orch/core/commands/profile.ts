// `orch profile list [--for chat|runs] [--json] | set-usage <name> chat|runs|both | show <name> | pick "<task>"` and `orch model list`. Ported from cmd_profile
// (lib/core/config.sh), cmd_profile_pick (lib/adapters/routing.sh) and cmd_model (lib/adapters/routing.sh).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { harnessUsage, profileAllowedFor, profileUsage, type Use } from "../../../../src/shared/profile-usage.ts";
import { orchHome, paths } from "../state/home.ts";
import { ensureHome } from "../state/profiles.ts";
import { readAnySnapshot, anyProfilePick, anyProfileRouteStdin } from "./any-profile-cli.ts";
import { isAnyProfileMode } from "../any-profile.ts";
import { HubError, hubResolveJson } from "../adapters/hub.ts";
import { loadEnv } from "../adapters/spawn.ts";
import { isSmartAutoModel, mergeSmartAuto, smartAutoTierOf } from "../adapters/smart-auto.ts";
import {
  PROFILE_PICK_USAGE,
  MODEL_LIST_USAGE,
  budgetCheck,
  modelListText,
  modelSlugResolve,
  profilePick,
  readCatalog,
  setting,
  type Catalog,
} from "../adapters/routing.ts";

export const PROFILE_USAGE = "dispatch.ts profile list | show <name> | pick \"<task>\" [--complexity …] [--kind K] [--policy free-only] [--data-policy no-train|may-train] | sanity [--profile NAME] | unset-env <name> <VAR>...";

async function loadCatalog(home: string): Promise<Catalog> {
  return readCatalog(paths.profiles(home));
}

async function loadMemory(home: string): Promise<any[]> {
  const text = await readFile(join(home, "memory.json"), "utf8").catch(() => "");
  if (text === "") return [];
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [];
}

function out(s: string): number {
  if (s !== "") process.stdout.write(s);
  return 0;
}

function err(s: string, code: number): number {
  process.stderr.write(s);
  return code;
}

// profile list: "*" marks the default profile. Insertion order, as jq to_entries.
export async function profileList(args: string[]): Promise<number> {
  let use: Use | "" = "";
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") json = true;
    else if (a === "--for") {
      const v = args[++i] ?? "";
      if (v !== "chat" && v !== "runs") return err(`profile list: --for must be chat or runs\n`, 2);
      use = v;
    } else return err(`profile list: unknown argument ${a}\n`, 2);
  }
  await ensureHome(orchHome());
  const cat = await loadCatalog(orchHome());
  const dflt = setting(cat, "default_profile", "");
  const names = Object.keys(cat.profiles ?? {}).filter((k) => use === "" || profileAllowedFor(cat, k, use));
  if (json) {
    const rows = names.map((k) => {
      const p: any = cat.profiles![k];
      return {
        name: k, harness: p.harness, model: p.model ?? "", default: k === dflt, enabled: p.enabled !== false,
        usage: profileUsage(cat, k), harness_usage: harnessUsage(cat, p.harness),
        available: { chat: profileAllowedFor(cat, k, "chat"), runs: profileAllowedFor(cat, k, "runs") },
      };
    });
    return out(JSON.stringify(rows, null, 2) + "\n");
  }
  const lines = names.map((k) => {
    const p: any = cat.profiles![k];
    return `${k === dflt ? "*" : ""}${k}\t${p.harness}\t${p.model ?? ""}\n`;
  });
  return out(lines.join(""));
}

// profile show <name> [--effective]: the profile as written in profiles.json (env values stay as written).
// --effective prints key, value and source (node, profile, defaults, builtin); same rule as profile_effective.
const BUILTIN_PROFILE_DEFAULTS: Record<string, unknown> = { parallel_ok: true, max_parallel: 15, flags: [], env: {} };
const EFFECTIVE_KEYS = ["parallel_ok", "max_parallel", "flags", "env", "timeout_min", "retry", "stall_min", "effort", "tier", "role", "cost", "quality", "speed", "risk"];
export async function profileShow(args: string[]): Promise<number> {
  const name = args[0] ?? "";
  if (name === "") return err("usage: dispatch.ts profile show <name> [--effective]\n", 2);
  const cat = await loadCatalog(orchHome());
  const prof = cat.profiles?.[name];
  if (!prof) {
    const avail = Object.keys(cat.profiles ?? {}).sort().join(", ");
    return err(`profile ${name}: unknown profile. Available: ${avail}\n`, 2);
  }
  if (args[1] === "--effective") {
    const d: Record<string, any> = (cat as any).defaults ?? {};
    const lines = EFFECTIVE_KEYS.map((k) => {
      let src = "builtin";
      let v: unknown = BUILTIN_PROFILE_DEFAULTS[k] ?? null;
      if (k === "env") {
        v = { ...(d.env ?? {}), ...(prof.env ?? {}) };
        src = prof.env !== undefined ? "profile" : d.env !== undefined ? "defaults" : "builtin";
      } else if (prof[k] !== undefined) { v = prof[k]; src = "profile"; }
      else if (d[k] !== undefined) { v = d[k]; src = "defaults"; }
      return `${k}\t${JSON.stringify(v)}\t${src}\n`;
    });
    return out(lines.join(""));
  }
  return out(JSON.stringify(prof, null, 2) + "\n");
}


// profile pick "<task>" [--complexity C] [--kind K]
export async function profilePickCommand(args: string[]): Promise<number> {
  let task = "";
  let complexity = "";
  let kind = "";
  let policy = "";
  let dataPolicy = "";
  let learn = false;
  let role = "";
  let exclude: string[] = [];
  let profileArg = "";
  let sandbox = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--role") { role = args[++i] ?? ""; continue; }
    if (a === "--exclude") { exclude = (args[++i] ?? "").split(",").filter((x) => x !== ""); continue; }
    if (a === "--profile") { profileArg = args[++i] ?? ""; continue; }
    if (a === "--sandbox") { sandbox = true; continue; }
    if (a === "--attempt") { i++; continue; }
    if (a === "--complexity") complexity = args[++i] ?? "";
    else if (a === "--kind") kind = args[++i] ?? "";
    else if (a === "--policy") policy = args[++i] ?? "";
    else if (a === "--data-policy") dataPolicy = args[++i] ?? "";
    else if (a === "--learn") learn = true;
    else if (a.startsWith("-")) return err(`profile pick: unknown option ${a}\n`, 2);
    else if (task === "") task = a;
  }
  if (policy !== "" && policy !== "free-only") return err(`profile pick: unknown policy ${policy}\n`, 2);
  if (!["", "no-train", "may-train"].includes(dataPolicy)) return err(`profile pick: --data-policy must be no-train or may-train\n`, 2);
  if (task === "") return err(`usage: ${PROFILE_PICK_USAGE}\n`, 2);
  const home = orchHome();
  if (complexity === "") {
    const words = task.trim().split(/\s+/).filter((w) => w !== "").length;
    complexity = words <= 8 ? "small" : "medium";
  }
  const cat = await loadCatalog(home);
  const budgetOk = await budgetCheck(cat);
  const mem = await loadMemory(home);
  if (role !== "" && !isAnyProfileMode(role)) return err(`profile pick: --role must be any-profile, any-profile-cheapest or any-profile-efficient\n`, 2);
  if (isAnyProfileMode(role)) {
    const r = anyProfilePick(cat, { mode: role, complexity, policy, dataPolicy, exclude, profile: profileArg, sandbox, snapshot: await readAnySnapshot(cat) });
    if (!r.ok) return err(`profile pick: ${r.error}\n`, 2);
    return out([`profile=${r.name}`, ...(r.modelId ? [`model=${r.modelId}`] : []), `role=${role}`, `reason=${r.reason}`].join("\n") + "\n");
  }
  const pick = profilePick(cat, mem, complexity, kind, budgetOk, learn, Math.random, { policy, dataPolicy });
  if (!pick) { return err(learn ? "profile pick: no free profile available\n" : "profile pick: no profile available\n", 2); }
  const { name, modelId, reason } = pick;
  const lines = [`profile=${name}`, ...(modelId ? [`model=${modelId}`] : []), `reason=${reason}`];
  const profile = cat.profiles?.[name];
  const ref = String(modelId ?? profile?.model ?? "");
  const model = modelSlugResolve(cat, name, ref) ?? ref;
  if (isSmartAutoModel(model) || isSmartAutoModel(ref)) {
    const e = await loadEnv(home);
    const { policy } = mergeSmartAuto(profile?.smart_auto, {}, e);
    const tier = policy.tier || smartAutoTierOf(model) || smartAutoTierOf(ref) || "balance";
    try {
      const expected = await hubResolveJson(e, { ...policy, tier });
      if (expected) { lines.push(`hub_expected=${expected.model}`); }
    } catch (error) {
      if (!(error instanceof HubError)) { throw error; }
      return err(`${error.message}\n`, error.rc);
    }
  }
  return out(lines.join("\n") + "\n");
}

// model list [--profile P] [--harness H]
export async function modelList(args: string[]): Promise<number> {
  let profile = "";
  let harness = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--profile") profile = args[++i] ?? "";
    else if (a === "--harness") harness = args[++i] ?? "";
    else return err(`model list: unknown argument ${a}\n`, 2);
  }
  const cat = await loadCatalog(orchHome());
  return out(modelListText(cat, profile, harness));
}

// profile route: pure routing over sanitized candidates from stdin JSON. No catalog, no profile config, no commands.
export async function profileRoute(args: string[]): Promise<number> {
  if (args.length > 0) return err(`profile route: takes no arguments (JSON request on stdin)\n`, 2);
  const r = anyProfileRouteStdin(await Bun.stdin.text());
  return r.ok ? out(JSON.stringify(r.decision) + "\n") : err(`profile route: ${r.error}\n`, 2);
}
