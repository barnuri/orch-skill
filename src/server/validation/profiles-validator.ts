import { CHAT_ROOTS_MAX, chatRootProblem, SCHEDULE_GRACE_MAX_HOURS } from "../../shared/chat-settings";
import type { Issue } from "../../shared/types/issue";
import { SmartAutoConfigError, validateSmartAutoProfiles } from "../../../skills/orch/core/adapters/smart-auto.ts";
import {
  isValidAllowedModelEntry,
  modelAllowEntryMatches,
} from "../../shared/types/model-pattern";
import {
  COMPLEXITY_VALUES,
  CONFIDENCE_VALUES,
  CONTROL_CHARS,
  COST_VALUES,
  ENV_REF,
  FORBIDDEN_ENV_KEYS,
  FORBIDDEN_ENV_PREFIXES,
  IDENTIFIER,
  LEARNING_DAYS_MAX,
  LEARNING_KEYS,
  LEARNING_SAMPLES_MAX,
  MAX_AUTH,
  MAX_DESCRIPTION_LEN,
  MAX_ENV,
  MAX_ENV_VALUE_LEN,
  MAX_EXAMPLE_LEN,
  MAX_EXAMPLE_TASKS,
  MAX_FLAG_LEN,
  MAX_FLAGS,
  MAX_MODEL_LEN,
  MAX_NODES_MAX,
  MAX_PARALLEL_MAX,
  MAX_MODELS,
  MAX_PRIORITY,
  MAX_PROFILES,
  MAX_TAG_LEN,
  MAX_TAGS,
  MIN_PRIORITY,
  MODEL_ID,
  MODEL_KEYS,
  PERCENT_MAX,
  PROFILE_KEYS,
  PROFILE_NAME,
  QUALITY_VALUES,
  RETENTION_MAX_DAYS,
  RISK_VALUES,
  ROOT_KEYS,
  OPTIONAL_ROOT_KEYS,
  DEFAULTS_KEYS,
  SECRET_KEY,
  SETTINGS_KEYS,
  SPEED_VALUES,
} from "./rules";
import { isPlainObject } from "./plain-object";

const ROOT_PATH: string = "$";
const REQUIRED: string = "required";
const MUST_BE_OBJECT: string = "must be an object";
const MUST_BE_STRING: string = "must be a string";
const MUST_BE_ARRAY: string = "must be an array";
const MUST_BE_BOOLEAN: string = "must be a boolean";
const MUST_BE_IDENTIFIER: string = "must be an identifier";
const NO_CONTROL_CHARS: string = "must not contain control characters";
const FORBIDDEN_ENV_KEY: string =
  "forbidden — changes which code runs when the harness spawns";
const PARTIAL_ENV_REF: string = "a reference must be exactly ${NAME}";
const SECRET_LITERAL: string = "looks like a secret — use ${NAME}";
const ENV_REF_MARKER: string = "${";

function isIntegerInRange(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isForbiddenEnvKey(key: string): boolean {
  if ((FORBIDDEN_ENV_KEYS as readonly string[]).includes(key)) {
    return true;
  }
  return FORBIDDEN_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Unknown keys are tolerated, never reported. A newer orch writes fields an older one does not know, and an older
 * orch must still open and save that file (it keeps the keys it does not understand). Only the fields this version
 * knows are validated.
 */
function unknownKeyIssues(
  _object: Record<string, unknown>,
  _allowed: readonly string[],
  _prefix: string,
): Issue[] {
  return [];
}

function textIssues(path: string, value: unknown, maxLength: number): Issue[] {
  if (typeof value !== "string") {
    return [{ path, reason: MUST_BE_STRING }];
  }
  const issues: Issue[] = [];
  if (value.length > maxLength) {
    issues.push({ path, reason: `at most ${maxLength} characters` });
  }
  if (CONTROL_CHARS.test(value)) {
    issues.push({ path, reason: NO_CONTROL_CHARS });
  }
  return issues;
}

function enumIssues(path: string, value: unknown, allowed: readonly string[]): Issue[] {
  if (typeof value !== "string" || !allowed.includes(value)) {
    return [{ path, reason: `must be one of ${allowed.join(", ")}` }];
  }
  return [];
}

function stringArrayIssues(path: string, value: unknown, maxItems: number, maxLen: number): Issue[] {
  if (!Array.isArray(value)) {
    return [{ path, reason: MUST_BE_ARRAY }];
  }
  const issues: Issue[] = [];
  if (value.length > maxItems) {
    issues.push({ path, reason: `at most ${maxItems} entries` });
  }
  value.forEach((entry: unknown, index: number) => {
    issues.push(...textIssues(`${path}[${index}]`, entry, maxLen));
  });
  return issues;
}

function usageIssues(path: string, value: unknown): Issue[] {
  if (!Array.isArray(value)) {
    return [{ path, reason: 'must be a non-empty array of "chat" and/or "runs"' }];
  }
  const issues: Issue[] = [];
  if (value.length === 0) {
    issues.push({ path, reason: 'must not be empty; use ["chat","runs"] for both' });
  }
  value.forEach((entry: unknown, index: number) => {
    if (entry !== "chat" && entry !== "runs") {
      issues.push({ path: `${path}[${index}]`, reason: 'must be "chat" or "runs"' });
    } else if (value.indexOf(entry) !== index) {
      issues.push({ path: `${path}[${index}]`, reason: "duplicate entry" });
    }
  });
  return issues;
}

function harnessUsageIssues(value: unknown, harnesses: readonly string[]): Issue[] {
  if (!isPlainObject(value)) {
    return [{ path: "settings.harness_usage", reason: MUST_BE_OBJECT }];
  }
  const issues: Issue[] = [];
  for (const [id, uses] of Object.entries(value)) {
    const path = `settings.harness_usage.${id}`;
    // A harness id this version does not know comes from a newer orch: tolerated, never an issue.
    issues.push(...usageIssues(path, uses));
  }
  return issues;
}

function defaultProfileIssues(value: unknown, profiles: unknown): Issue[] {
  const path = "settings.default_profile";
  if (typeof value !== "string") {
    return [{ path, reason: MUST_BE_STRING }];
  }
  if (!isPlainObject(profiles)) {
    return [];
  }
  const profileNames = Object.keys(profiles);
  if (profileNames.length === 0) {
    return value === "" ? [] : [{ path, reason: "must be empty when there are no profiles" }];
  }
  return profileNames.includes(value) ? [] : [{ path, reason: "no such profile" }];
}

// Empty means "no planner": `orch plan` then refuses and names the setting.
function plannerProfileIssues(value: unknown, profiles: unknown): Issue[] {
  const path = "settings.planner_profile";
  if (typeof value !== "string") {
    return [{ path, reason: MUST_BE_STRING }];
  }
  if (value === "" || !isPlainObject(profiles)) {
    return [];
  }
  return Object.keys(profiles).includes(value) ? [] : [{ path, reason: "no such profile" }];
}

function learningIssues(learning: unknown): Issue[] {
  if (!isPlainObject(learning)) {
    return [{ path: "settings.learning", reason: MUST_BE_OBJECT }];
  }
  const issues = unknownKeyIssues(learning, LEARNING_KEYS, "settings.learning");
  if ("min_samples" in learning && !isIntegerInRange(learning["min_samples"], 1, LEARNING_SAMPLES_MAX)) {
    issues.push({
      path: "settings.learning.min_samples",
      reason: `must be an integer 1-${LEARNING_SAMPLES_MAX}`,
    });
  }
  for (const key of ["recency_days", "dismiss_ttl_days"] as const) {
    if (key in learning && !isIntegerInRange(learning[key], 1, LEARNING_DAYS_MAX)) {
      issues.push({
        path: `settings.learning.${key}`,
        reason: `must be an integer 1-${LEARNING_DAYS_MAX}`,
      });
    }
  }
  for (const key of ["auto_record_memory", "auto_scan_on_finish", "auto_apply_safe"] as const) {
    if (key in learning && typeof learning[key] !== "boolean") {
      issues.push({ path: `settings.learning.${key}`, reason: MUST_BE_BOOLEAN });
    }
  }
  return issues;
}

function chatSettingsIssues(settings: Record<string, unknown>): Issue[] {
  const issues: Issue[] = [];
  if ("schedule_grace_hours" in settings && !isIntegerInRange(settings["schedule_grace_hours"], 0, SCHEDULE_GRACE_MAX_HOURS)) {
    issues.push({ path: "settings.schedule_grace_hours", reason: `must be an integer 0-${SCHEDULE_GRACE_MAX_HOURS}` });
  }
  if ("monitor_allow_link_local" in settings && typeof settings["monitor_allow_link_local"] !== "boolean") {
    issues.push({ path: "settings.monitor_allow_link_local", reason: MUST_BE_BOOLEAN });
  }
  if ("freehand_host_ok" in settings && typeof settings["freehand_host_ok"] !== "boolean") {
    issues.push({ path: "settings.freehand_host_ok", reason: MUST_BE_BOOLEAN });
  }
  if ("free_only" in settings && typeof settings["free_only"] !== "boolean") {
    issues.push({ path: "settings.free_only", reason: MUST_BE_BOOLEAN });
  }
  if ("auto_kill_ghosts" in settings && typeof settings["auto_kill_ghosts"] !== "boolean") {
    issues.push({ path: "settings.auto_kill_ghosts", reason: MUST_BE_BOOLEAN });
  }
  if ("coordinator_model" in settings && (typeof settings["coordinator_model"] !== "string" || settings["coordinator_model"] === "")) {
    issues.push({ path: "settings.coordinator_model", reason: "must be a non-empty string" });
  }
  if ("coordinator_rotate_tokens" in settings && !isIntegerInRange(settings["coordinator_rotate_tokens"], 1, Number.MAX_SAFE_INTEGER)) {
    issues.push({ path: "settings.coordinator_rotate_tokens", reason: "must be an integer >= 1" });
  }
  if ("coordinator_allow_1m" in settings && typeof settings["coordinator_allow_1m"] !== "boolean") {
    issues.push({ path: "settings.coordinator_allow_1m", reason: MUST_BE_BOOLEAN });
  }
  if ("coordinator_autocompact" in settings && typeof settings["coordinator_autocompact"] !== "boolean") {
    issues.push({ path: "settings.coordinator_autocompact", reason: MUST_BE_BOOLEAN });
  }
  if ("chat_roots" in settings) {
    const roots = settings["chat_roots"];
    if (!Array.isArray(roots)) {
      issues.push({ path: "settings.chat_roots", reason: MUST_BE_ARRAY });
    } else {
      if (roots.length > CHAT_ROOTS_MAX) {
        issues.push({ path: "settings.chat_roots", reason: `at most ${CHAT_ROOTS_MAX} entries` });
      }
      roots.forEach((entry: unknown, index: number) => {
        const path = `settings.chat_roots[${index}]`;
        if (typeof entry !== "string") {
          issues.push({ path, reason: MUST_BE_STRING });
          return;
        }
        const why = chatRootProblem(entry);
        if (why !== null) {
          issues.push({ path, reason: why });
        }
      });
    }
  }
  return issues;
}

function settingsIssues(settings: unknown, profiles: unknown, harnesses: readonly string[]): Issue[] {
  if (!isPlainObject(settings)) {
    return [{ path: "settings", reason: MUST_BE_OBJECT }];
  }
  const issues = unknownKeyIssues(settings, SETTINGS_KEYS, "settings");
  if ("default_profile" in settings) {
    issues.push(...defaultProfileIssues(settings["default_profile"], profiles));
  }
  if ("retention_days" in settings && !isIntegerInRange(settings["retention_days"], 0, RETENTION_MAX_DAYS)) {
    issues.push({
      path: "settings.retention_days",
      reason: `must be an integer 0-${RETENTION_MAX_DAYS}`,
    });
  }
  if ("budget_threshold" in settings && !isIntegerInRange(settings["budget_threshold"], 0, PERCENT_MAX)) {
    issues.push({
      path: "settings.budget_threshold",
      reason: `must be an integer 0-${PERCENT_MAX}`,
    });
  }
  if ("max_parallel" in settings && !isIntegerInRange(settings["max_parallel"], 1, MAX_PARALLEL_MAX)) {
    issues.push({ path: "settings.max_parallel", reason: `must be an integer 1-${MAX_PARALLEL_MAX}` });
  }
  if (
    "max_attempts" in settings &&
    !(settings["max_attempts"] === -1 || isIntegerInRange(settings["max_attempts"], 1, Number.MAX_SAFE_INTEGER))
  ) {
    issues.push({ path: "settings.max_attempts", reason: "must be -1 or an integer >= 1" });
  }
  if ("stale_minutes" in settings && !isIntegerInRange(settings["stale_minutes"], 1, Number.MAX_SAFE_INTEGER)) {
    issues.push({ path: "settings.stale_minutes", reason: "must be an integer >= 1" });
  }
  if ("health_every_sec" in settings && !isIntegerInRange(settings["health_every_sec"], 5, 3600)) {
    issues.push({ path: "settings.health_every_sec", reason: "must be an integer 5-3600" });
  }
  if ("max_nodes" in settings && !isIntegerInRange(settings["max_nodes"], 1, MAX_NODES_MAX)) {
    issues.push({ path: "settings.max_nodes", reason: `must be an integer 1-${MAX_NODES_MAX}` });
  }
  if ("herdr" in settings && typeof settings["herdr"] !== "boolean") {
    issues.push({ path: "settings.herdr", reason: MUST_BE_BOOLEAN });
  }
  issues.push(...chatSettingsIssues(settings));
  if ("planner_profile" in settings) {
    issues.push(...plannerProfileIssues(settings["planner_profile"], profiles));
  }
  if ("learning" in settings) {
    issues.push(...learningIssues(settings["learning"]));
  }
  if ("active_harness" in settings && settings["active_harness"] !== null && (typeof settings["active_harness"] !== "string" || (settings["active_harness"] !== "" && !harnesses.includes(settings["active_harness"])))) {
    issues.push({ path: "settings.active_harness", reason: `must be one of: ${harnesses.join(" ")}` });
  }
  if ("harness_usage" in settings) {
    issues.push(...harnessUsageIssues(settings["harness_usage"], harnesses));
  }
  if ("disabled_harnesses" in settings) {
    issues.push(...stringArrayIssues("settings.disabled_harnesses", settings["disabled_harnesses"], MAX_PROFILES, MAX_MODEL_LEN));
    const list = settings["disabled_harnesses"];
    if (Array.isArray(list)) {
      list.forEach((entry: unknown, index: number) => {
        void index;
        void entry;
      });
    }
  }
  return issues;
}

function modelIdIssues(name: string): Issue[] {
  const path = `models.${name}`;
  return MODEL_ID.test(name) ? [] : [{ path, reason: "invalid id" }];
}

function modelIssues(name: string, spec: unknown, harnesses: readonly string[]): Issue[] {
  const path = `models.${name}`;
  const issues = modelIdIssues(name);
  if (!isPlainObject(spec)) {
    issues.push({ path, reason: MUST_BE_OBJECT });
    return issues;
  }
  issues.push(...unknownKeyIssues(spec, MODEL_KEYS, path));
  if (!("slug" in spec)) {
    issues.push({ path: `${path}.slug`, reason: REQUIRED });
  } else {
    issues.push(...textIssues(`${path}.slug`, spec["slug"], MAX_MODEL_LEN));
  }
  if (!("harnesses" in spec)) {
    issues.push({ path: `${path}.harnesses`, reason: REQUIRED });
  } else {
    const harnessList = spec["harnesses"];
    if (!Array.isArray(harnessList) || harnessList.length === 0) {
      issues.push({ path: `${path}.harnesses`, reason: "must be a non-empty array" });
    } else {
      harnessList.forEach((h: unknown, index: number) => {
        if (typeof h !== "string" || h === "") {
          issues.push({ path: `${path}.harnesses[${index}]`, reason: MUST_BE_STRING });
        }
      });
    }
  }
  if ("behaves_as" in spec) {
    issues.push(...textIssues(`${path}.behaves_as`, spec["behaves_as"], MAX_MODEL_LEN));
  }
  if ("description" in spec) {
    issues.push(...textIssues(`${path}.description`, spec["description"], MAX_DESCRIPTION_LEN));
  }
  if ("cost" in spec) {
    issues.push(...enumIssues(`${path}.cost`, spec["cost"], COST_VALUES));
  }
  if ("quality" in spec) {
    issues.push(...enumIssues(`${path}.quality`, spec["quality"], QUALITY_VALUES));
  }
  if ("speed" in spec) {
    issues.push(...enumIssues(`${path}.speed`, spec["speed"], SPEED_VALUES));
  }
  if ("max_complexity" in spec) {
    issues.push(...enumIssues(`${path}.max_complexity`, spec["max_complexity"], COMPLEXITY_VALUES));
  }
  if ("tags" in spec) {
    issues.push(...stringArrayIssues(`${path}.tags`, spec["tags"], MAX_TAGS, MAX_TAG_LEN));
  }
  return issues;
}

function modelsMapIssues(models: unknown, harnesses: readonly string[]): Issue[] {
  if (!isPlainObject(models)) {
    return [{ path: "models", reason: MUST_BE_OBJECT }];
  }
  const entries = Object.entries(models);
  const issues: Issue[] =
    entries.length > MAX_MODELS ? [{ path: "models", reason: `at most ${MAX_MODELS} models` }] : [];
  for (const [name, spec] of entries) {
    issues.push(...modelIssues(name, spec, harnesses));
  }
  return issues;
}

function harnessIssues(path: string, spec: Record<string, unknown>, harnesses: readonly string[]): Issue[] {
  if (!("harness" in spec)) {
    return [{ path, reason: REQUIRED }];
  }
  const harness = spec["harness"];
  // An id from a newer orch is tolerated: the profile loads, it just cannot run on this version.
  if (typeof harness === "string" && harness !== "") {
    return [];
  }
  return [{ path, reason: MUST_BE_STRING }];
}

function flagsIssues(path: string, flags: unknown): Issue[] {
  if (!Array.isArray(flags)) {
    return [{ path, reason: MUST_BE_ARRAY }];
  }
  const issues: Issue[] = [];
  if (flags.length > MAX_FLAGS) {
    issues.push({ path, reason: `at most ${MAX_FLAGS} flags` });
  }
  flags.forEach((flag: unknown, index: number) => {
    const flagPath = `${path}[${index}]`;
    if (flag === "") {
      issues.push({ path: flagPath, reason: "must not be empty" });
      return;
    }
    issues.push(...textIssues(flagPath, flag, MAX_FLAG_LEN));
  });
  return issues;
}

function envValueIssues(path: string, key: string, value: unknown): Issue[] {
  const issues = textIssues(path, value, MAX_ENV_VALUE_LEN);
  if (typeof value !== "string") {
    return issues;
  }
  const isReference = ENV_REF.test(value);
  if (value.includes(ENV_REF_MARKER) && !isReference) {
    issues.push({ path, reason: PARTIAL_ENV_REF });
  }
  if (SECRET_KEY.test(key) && !isReference) {
    issues.push({ path, reason: SECRET_LITERAL });
  }
  return issues;
}

function envIssues(path: string, env: unknown): Issue[] {
  if (!isPlainObject(env)) {
    return [{ path, reason: MUST_BE_OBJECT }];
  }
  const issues: Issue[] = [];
  const keys = Object.keys(env);
  if (keys.length > MAX_ENV) {
    issues.push({ path, reason: `at most ${MAX_ENV} variables` });
  }
  for (const key of keys) {
    const keyPath = `${path}.${key}`;
    if (!IDENTIFIER.test(key)) {
      issues.push({ path: keyPath, reason: MUST_BE_IDENTIFIER });
    } else if (isForbiddenEnvKey(key)) {
      issues.push({ path: keyPath, reason: FORBIDDEN_ENV_KEY });
    }
    issues.push(...envValueIssues(keyPath, key, env[key]));
  }
  return issues;
}

function authIssues(path: string, auth: unknown): Issue[] {
  if (!Array.isArray(auth)) {
    return [{ path, reason: MUST_BE_ARRAY }];
  }
  const issues: Issue[] = [];
  if (auth.length > MAX_AUTH) {
    issues.push({ path, reason: `at most ${MAX_AUTH} entries` });
  }
  const seen = new Set<string>();
  auth.forEach((entry: unknown, index: number) => {
    const entryPath = `${path}[${index}]`;
    if (typeof entry !== "string" || !IDENTIFIER.test(entry)) {
      issues.push({ path: entryPath, reason: MUST_BE_IDENTIFIER });
      return;
    }
    if (seen.has(entry)) {
      issues.push({ path: entryPath, reason: "duplicate" });
    }
    seen.add(entry);
  });
  return issues;
}

function profileCrossIssues(
  name: string,
  spec: Record<string, unknown>,
  models: Record<string, unknown>,
  profileNames: string[],
  harnesses: readonly string[],
  modelWellFormed: boolean,
): Issue[] {
  const path = `profiles.${name}`;
  const issues: Issue[] = [];
  // An unknown harness is already reported at `.harness`; deriving a second
  // "model does not support this harness" from it would only be noise.
  const declared = spec["harness"];
  const harness = typeof declared === "string" && harnesses.includes(declared) ? declared : "";
  if (modelWellFormed && typeof spec["model"] === "string" && spec["model"] !== "") {
    const modelId = spec["model"];
    const modelSpec = models[modelId];
    if (!isPlainObject(modelSpec)) {
      issues.push({ path: `${path}.model`, reason: "no such model id" });
    } else if (harness !== "") {
      const harnessList = modelSpec["harnesses"];
      if (!Array.isArray(harnessList) || !harnessList.includes(harness)) {
        issues.push({ path: `${path}.model`, reason: "model does not support this harness" });
      }
    }
  }
  if ("allowed_models" in spec && Array.isArray(spec["allowed_models"])) {
    spec["allowed_models"].forEach((entry: unknown, index: number) => {
      const entryPath = `${path}.allowed_models[${index}]`;
      if (typeof entry !== "string") {
        issues.push({ path: entryPath, reason: MUST_BE_STRING });
        return;
      }
      if (!isValidAllowedModelEntry(entry, MAX_MODEL_LEN)) {
        issues.push({ path: entryPath, reason: "invalid model id or pattern" });
        return;
      }
      const modelSpec = models[entry];
      if (isPlainObject(modelSpec)) {
        if (harness !== "") {
          const harnessList = modelSpec["harnesses"];
          if (!Array.isArray(harnessList) || !harnessList.includes(harness)) {
            issues.push({ path: entryPath, reason: "model does not support this harness" });
          }
        }
        return;
      }
      const matches = Object.entries(models).some(([id, raw]) => {
        if (!isPlainObject(raw)) {
          return false;
        }
        const harnessList = raw["harnesses"];
        if (harness !== "" && (!Array.isArray(harnessList) || !harnessList.includes(harness))) {
          return false;
        }
        const slug = typeof raw["slug"] === "string" ? raw["slug"] : "";
        return modelAllowEntryMatches(entry, id, slug);
      });
      if (!matches) {
        issues.push({ path: entryPath, reason: "no catalog model matches this pattern" });
      }
    });
  }
  // A malformed allowlist makes membership undefined — the entry issues above say enough.
  const allowlistWellFormed = !issues.some((issue) =>
    issue.path.startsWith(`${path}.allowed_models`));
  if (
    modelWellFormed
    && allowlistWellFormed
    && typeof spec["model"] === "string"
    && spec["model"] !== ""
    && Array.isArray(spec["allowed_models"])
    && spec["allowed_models"].length > 0
  ) {
    const modelId = spec["model"];
    const modelSpec = models[modelId];
    const slug = isPlainObject(modelSpec) && typeof modelSpec["slug"] === "string"
      ? modelSpec["slug"]
      : "";
    const allowed = spec["allowed_models"].some(
      (entry) => typeof entry === "string" && modelAllowEntryMatches(entry, modelId, slug),
    );
    if (!allowed) {
      issues.push({ path: `${path}.model`, reason: "not in allowed_models" });
    }
  }
  if ("fallback" in spec && typeof spec["fallback"] === "string" && spec["fallback"] !== "") {
    if (!profileNames.includes(spec["fallback"])) {
      issues.push({ path: `${path}.fallback`, reason: "no such profile" });
    }
    if (spec["fallback"] === name) {
      issues.push({ path: `${path}.fallback`, reason: "must not reference itself" });
    }
  }
  return issues;
}

function profileIssues(
  name: string,
  spec: unknown,
  harnesses: readonly string[],
  models: Record<string, unknown>,
  profileNames: string[],
): Issue[] {
  const path = `profiles.${name}`;
  const issues: Issue[] = PROFILE_NAME.test(name) ? [] : [{ path, reason: "invalid name" }];
  if (!isPlainObject(spec)) {
    issues.push({ path, reason: MUST_BE_OBJECT });
    return issues;
  }
  issues.push(...unknownKeyIssues(spec, PROFILE_KEYS, path));
  try {
    validateSmartAutoProfiles({ [name]: { smart_auto: spec["smart_auto"] } });
  } catch (error) {
    if (!(error instanceof SmartAutoConfigError)) { throw error; }
    const split = error.message.indexOf(" ");
    issues.push({ path: error.message.slice(0, split), reason: error.message.slice(split + 1) });
  }
  issues.push(...harnessIssues(`${path}.harness`, spec, harnesses));
  let modelWellFormed = true;
  if ("model" in spec) {
    const modelIssues = textIssues(`${path}.model`, spec["model"], MAX_MODEL_LEN);
    issues.push(...modelIssues);
    modelWellFormed = modelIssues.length === 0;
  } else {
    modelWellFormed = false;
  }
  if ("allowed_models" in spec) {
    issues.push(...stringArrayIssues(`${path}.allowed_models`, spec["allowed_models"], MAX_TAGS, MAX_MODEL_LEN));
  }
  if ("description" in spec) {
    issues.push(...textIssues(`${path}.description`, spec["description"], MAX_DESCRIPTION_LEN));
  }
  if ("cost" in spec) {
    issues.push(...enumIssues(`${path}.cost`, spec["cost"], COST_VALUES));
  }
  if ("quality" in spec) {
    issues.push(...enumIssues(`${path}.quality`, spec["quality"], QUALITY_VALUES));
  }
  if ("speed" in spec) {
    issues.push(...enumIssues(`${path}.speed`, spec["speed"], SPEED_VALUES));
  }
  if ("risk" in spec) {
    issues.push(...enumIssues(`${path}.risk`, spec["risk"], RISK_VALUES));
  }
  if ("enabled" in spec && typeof spec["enabled"] !== "boolean") {
    issues.push({ path: `${path}.enabled`, reason: MUST_BE_BOOLEAN });
  }
  for (const key of ["harness_pin", "freehand_host_ok"]) {
    if (key in spec && typeof spec[key] !== "boolean") issues.push({ path: `${path}.${key}`, reason: MUST_BE_BOOLEAN });
  }
  if ("tags" in spec) {
    issues.push(...stringArrayIssues(`${path}.tags`, spec["tags"], MAX_TAGS, MAX_TAG_LEN));
  }
  if ("strengths" in spec) {
    issues.push(...stringArrayIssues(`${path}.strengths`, spec["strengths"], MAX_TAGS, MAX_TAG_LEN));
  }
  if ("avoid_for" in spec) {
    issues.push(...stringArrayIssues(`${path}.avoid_for`, spec["avoid_for"], MAX_TAGS, MAX_TAG_LEN));
  }
  if ("min_complexity" in spec) {
    issues.push(...enumIssues(`${path}.min_complexity`, spec["min_complexity"], COMPLEXITY_VALUES));
  }
  if ("max_complexity" in spec) {
    issues.push(...enumIssues(`${path}.max_complexity`, spec["max_complexity"], COMPLEXITY_VALUES));
  }
  if ("parallel_ok" in spec && typeof spec["parallel_ok"] !== "boolean") {
    issues.push({ path: `${path}.parallel_ok`, reason: MUST_BE_BOOLEAN });
  }
  if ("usage" in spec) {
    issues.push(...usageIssues(`${path}.usage`, spec["usage"]));
  } else {
    issues.push({ path: `${path}.usage`, reason: 'required; use ["chat"], ["runs"] or ["chat","runs"]' });
  }
  if ("priority" in spec && !isIntegerInRange(spec["priority"], MIN_PRIORITY, MAX_PRIORITY)) {
    issues.push({
      path: `${path}.priority`,
      reason: `must be an integer ${MIN_PRIORITY}-${MAX_PRIORITY}`,
    });
  }
  if ("fallback" in spec) {
    issues.push(...textIssues(`${path}.fallback`, spec["fallback"], MAX_MODEL_LEN));
  }
  if ("example_tasks" in spec) {
    issues.push(...stringArrayIssues(`${path}.example_tasks`, spec["example_tasks"], MAX_EXAMPLE_TASKS, MAX_EXAMPLE_LEN));
  }
  if ("flags" in spec) {
    issues.push(...flagsIssues(`${path}.flags`, spec["flags"]));
  }
  if ("env" in spec) {
    issues.push(...envIssues(`${path}.env`, spec["env"]));
  }
  if ("auth" in spec) {
    issues.push(...authIssues(`${path}.auth`, spec["auth"]));
  }
  issues.push(...profileCrossIssues(name, spec, models, profileNames, harnesses, modelWellFormed));
  return issues;
}

function profilesMapIssues(
  profiles: unknown,
  harnesses: readonly string[],
  models: Record<string, unknown>,
): Issue[] {
  if (!isPlainObject(profiles)) {
    return [{ path: "profiles", reason: MUST_BE_OBJECT }];
  }
  const entries = Object.entries(profiles);
  const profileNames = entries.map(([name]) => name);
  const issues: Issue[] =
    entries.length > MAX_PROFILES ? [{ path: "profiles", reason: `at most ${MAX_PROFILES} profiles` }] : [];
  for (const [name, spec] of entries) {
    issues.push(...profileIssues(name, spec, harnesses, models, profileNames));
  }
  return issues;
}

/**
 * Validates a parsed profiles.json against every rule, collecting ALL issues
 * with dotted paths (e.g. `profiles.claude-hub.env.KEY`) instead of stopping
 * at the first one, so the dashboard can attach each issue to its field.
 */
// defaults: the profile defaults block. max_parallel is -1 (unlimited) or an integer 1..32, as
// `settings set defaults.max_parallel` accepts. parallel_ok is a boolean.
// Other keys are checked for name only here; profile-level validation covers their shapes.
function defaultsIssues(defaults: unknown): Issue[] {
  if (!isPlainObject(defaults)) {
    return [{ path: "defaults", reason: MUST_BE_OBJECT }];
  }
  const issues = unknownKeyIssues(defaults, DEFAULTS_KEYS, "defaults");
  if (
    "max_parallel" in defaults
    && !(defaults["max_parallel"] === -1 || isIntegerInRange(defaults["max_parallel"], 1, 32))
  ) {
    issues.push({ path: "defaults.max_parallel", reason: "must be -1 or an integer 1-32" });
  }
  if ("usage" in defaults) {
    issues.push(...usageIssues("defaults.usage", defaults["usage"]));
  }
  if ("parallel_ok" in defaults && typeof defaults["parallel_ok"] !== "boolean") {
    issues.push({ path: "defaults.parallel_ok", reason: MUST_BE_BOOLEAN });
  }
  return issues;
}

/**
 * Validates one whole profiles.json document. Returns every issue, so the dashboard can attach
 * each one to its field. Pure: no file reads.
 * @param harnesses the harness ids valid for this build (from argv in core/adapters/spawn.ts).
 */
export function profilesIssues(document: unknown, harnesses: readonly string[]): Issue[] {
  if (!isPlainObject(document)) {
    return [{ path: ROOT_PATH, reason: MUST_BE_OBJECT }];
  }
  const issues = unknownKeyIssues(document, [...ROOT_KEYS, ...OPTIONAL_ROOT_KEYS], "");
  for (const key of ROOT_KEYS) {
    if (!(key in document)) {
      issues.push({ path: key, reason: REQUIRED });
    }
  }
  if ("defaults" in document) {
    issues.push(...defaultsIssues(document["defaults"]));
  }
  const models = isPlainObject(document["models"]) ? document["models"] : {};
  if ("settings" in document) {
    issues.push(...settingsIssues(document["settings"], document["profiles"], harnesses));
  }
  if ("models" in document) {
    issues.push(...modelsMapIssues(document["models"], harnesses));
  }
  if ("profiles" in document) {
    issues.push(...profilesMapIssues(document["profiles"], harnesses, models));
  }
  return issues;
}

// Exported for suggestions-validator reuse.
export { CONFIDENCE_VALUES };
