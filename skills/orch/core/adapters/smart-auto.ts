export const SMART_AUTO_TIERS = ["efficiency", "balance", "intelligence", "fast"];

interface SmartAutoFilters {
  include?: string[];
  exclude?: string[];
}

export interface SmartAutoPolicy extends SmartAutoFilters {
  tier?: "efficiency" | "balance" | "intelligence" | "fast";
  min_context?: number;
}

export class SmartAutoConfigError extends Error {}

const isGlob = (value: unknown): value is string =>
  typeof value === "string" && /^[!-~]+$/.test(value) && !value.includes(",");

export function validateSmartAutoProfiles(profiles?: Record<string, { smart_auto?: unknown }>): void {
  for (const [name, profile] of Object.entries(profiles ?? {})) {
    const value = profile?.smart_auto;
    if (value === undefined) { continue; }
    const path = `profiles.${name}.smart_auto`;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new SmartAutoConfigError(`${path} must be an object`);
    }
    const fields = value as Record<string, unknown>;
    for (const [key, field] of Object.entries(fields)) {
      if (key === "include" || key === "exclude") {
        if (!Array.isArray(field) || !field.every(isGlob)) {
          throw new SmartAutoConfigError(`${path}.${key} must be an array of non-empty glob strings without commas or whitespace`);
        }
      } else if (key === "tier") {
        if (typeof field !== "string" || !SMART_AUTO_TIERS.includes(field)) {
          throw new SmartAutoConfigError(`${path}.tier must be one of: ${SMART_AUTO_TIERS.join(", ")}`);
        }
      } else if (key === "min_context") {
        if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) {
          throw new SmartAutoConfigError(`${path}.min_context must be a non-negative integer token count`);
        }
      } else {
        throw new SmartAutoConfigError(`${path}.${key} is not supported`);
      }
    }
  }
}

export function parseSmartAutoGlobs(value: string | undefined, source: string): string[] {
  if (value === undefined || value.startsWith("--")) {
    throw new SmartAutoConfigError(`${source} requires a comma-separated glob list`);
  }
  if (value.trim() === "") { return []; }
  const globs = value.split(",").map((glob) => glob.trim());
  if (!globs.every(isGlob)) {
    throw new SmartAutoConfigError(`${source} must contain non-empty globs without whitespace`);
  }
  return [...new Set(globs)];
}

export function mergeSmartAuto(
  profile: SmartAutoPolicy = {},
  node: SmartAutoFilters = {},
  env: Record<string, string | undefined> = {},
): { policy: SmartAutoPolicy; includeOverride: string | undefined } {
  const envInclude = env.ORCH_SMART_AUTO_INCLUDE;
  const envExclude = env.ORCH_SMART_AUTO_EXCLUDE;
  const include = envInclude === undefined ? node.include ?? profile.include : parseSmartAutoGlobs(envInclude, "ORCH_SMART_AUTO_INCLUDE");
  const exclude = [...new Set([
    ...(profile.exclude ?? []),
    ...(node.exclude ?? []),
    ...(envExclude === undefined ? [] : parseSmartAutoGlobs(envExclude, "ORCH_SMART_AUTO_EXCLUDE")),
  ])];
  const includeOverride = profile.include !== undefined
    ? envInclude !== undefined ? "ORCH_SMART_AUTO_INCLUDE" : node.include !== undefined ? "node --sa-include" : undefined
    : undefined;
  return {
    policy: { ...profile, ...(include !== undefined ? { include: [...new Set(include)] } : {}), ...(exclude.length ? { exclude } : {}) },
    includeOverride,
  };
}

export function isSmartAutoModel(model: string): boolean {
  return /(?:^|\/)(?:hub-)?smart-auto(?:-|$)/.test(model);
}

export function smartAutoTierOf(model: string): string {
  const tier = isSmartAutoModel(model) ? /-([a-z]+)$/.exec(model)?.[1] : undefined;
  return tier && SMART_AUTO_TIERS.includes(tier) ? tier : "";
}

export function isHubModel(model: string, modelId = ""): boolean {
  return isSmartAutoModel(model) || isSmartAutoModel(modelId) || modelId.startsWith("hub-") || /^(?:llm-hub\/|hub[/-])/.test(model);
}

export function modelArgIndex(args: string[]): number {
  let index = -1;
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const arg = args[i]!;
    if (arg === "-m" || arg === "--model") { index = i++; }
    else if (arg.startsWith("--model=") || arg.startsWith("-m=")) { index = i; }
  }
  return index;
}

export function modelArg(args: string[]): string {
  const index = modelArgIndex(args);
  const arg = args[index] ?? "";
  return arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : index < 0 ? "" : args[index + 1] ?? "";
}
