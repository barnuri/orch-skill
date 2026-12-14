import type { FreeKeyProviderId } from "./free-key-providers";

/** The public throwaway repository the task tests run in. Its pull requests are never merged. */
export const TASK_TEST_REPO = "barnuri/agent-sandbox-public-scratch";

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
};

export const TASK_TEST_TITLE = "Task test: add slugify(s) with tests";

/** The issue body of a task test. The `sandbox-model:` line pins the model. */
export function taskTestBody(model: string): string {
  return [
    "Add a function `slugify(s: string): string` to `src/slug.ts` and tests for it in `src/slug.test.ts` (bun test).",
    "It lowercases, trims, replaces each run of non-alphanumeric characters with one `-` and strips leading and trailing `-`.",
    "",
    `sandbox-model: ${model}`,
  ].join("\n");
}
