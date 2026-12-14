import { z } from "zod";

export const LLM_HUB_STATES = ["ready", "forward_down", "cluster_down", "ui_disabled"] as const;

/** What the orch server sees on the loopback port the agent-sandbox autostart forwards to the in-cluster llm-hub. */
export const SandboxLlmHubSchema = z.object({
  state: z.enum(LLM_HUB_STATES),
  /** The UI address the browser opens. Only meaningful when the browser runs on the host of the forward. */
  url: z.string(),
  /** Number of models the hub lists, or null when it was not read. */
  models: z.number().int().nonnegative().nullable(),
  /** What went wrong, in one sentence. Empty when ready. */
  message: z.string(),
  /** The exact command that restarts the autostart (and its forwards). Empty when ready. */
  fix: z.string(),
});

export type SandboxLlmHub = z.infer<typeof SandboxLlmHubSchema>;
export type LlmHubState = (typeof LLM_HUB_STATES)[number];
