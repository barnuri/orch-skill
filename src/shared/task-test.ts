import type { FreeKeyProviderId } from "./free-key-providers";

/** The public throwaway repository the task tests run in. Its pull requests are never merged. */
export const TASK_TEST_REPO = "barnuri/agent-sandbox-scratch";

/** The one model each provider's task test pins (hub model id, no fallback). A provider without a row has no test. */
export const TASK_TEST_MODELS: Partial<Record<FreeKeyProviderId, string>> = {
  groq: "groq/openai/gpt-oss-120b",
  gemini: "gemini/models/gemini-2.5-flash",
  zen: "zen/deepseek-v4.1-flash-free",
  mistral: "mistral/codestral-latest",
  openrouter: "openrouter-free/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  cerebras: "cerebras/gpt-oss-120b",
  zai: "zai/glm-4.7-flash",
  nvidia: "nvidia/moonshotai/kimi-k3.1-pro",
  cohere: "cohere/command-a*",
  ovh: "ovh/gpt-oss-120b",
  regolo: "regolo/gpt-oss-120b",
  freeinference: "freeinference/glm-5.3-flash",
};

export const TASK_TEST_TITLE = "Task test: add slugify(s) with tests";

/** The issue body of a task test. The `sandbox-model:` line pins the model. */
export function taskTestBody(model: string): string {
  return taskTestBodyWithLine(`sandbox-model: ${model}`);
}

/** The issue body with any one pin line (`sandbox-model: ...` or `sandbox-harness: ...`). */
export function taskTestBodyWithLine(pinLine: string): string {
  return [
    "Add a function `slugify(s: string): string` to `src/slug.ts` and tests for it in `src/slug.test.ts` (bun test).",
    "It lowercases, trims, replaces each run of non-alphanumeric characters with one `-` and strips leading and trailing `-`.",
    "",
    pinLine,
  ].join("\n");
}

const NATIVE_MODEL = /^native:([A-Za-z0-9][A-Za-z0-9._/-]{0,127})$/;

/**
 * The task test of a harness or native source, by its budget source id: `login:kilo`, `login:cline`
 * or `native:<opencode free model>`. Null when the id has no test.
 */
export function sourceTaskTest(sourceId: string): { readonly model: string; readonly pinLine: string } | null {
  if (sourceId === "login:kilo") return { model: "kilo/kilo-auto/free", pinLine: "sandbox-harness: kilo" };
  if (sourceId === "login:cline") return { model: "cline free model", pinLine: "sandbox-harness: cline" };
  if (sourceId === "login:copilot-cli") return { model: "copilot auto", pinLine: "sandbox-harness: copilot-cli" };
  const external = /^login:(jules|kiro|devin|cursor)$/.exec(sourceId)?.[1];
  if (external !== undefined) return { model: `${external} external agent`, pinLine: `sandbox-harness: ${external}` };
  const native = NATIVE_MODEL.exec(sourceId);
  return native?.[1] === undefined ? null : { model: native[1], pinLine: `sandbox-model: native:${native[1]}` };
}
