import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

export function aiderCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "aider",
    argv: ["--yes", "--no-stream", "--message", prompt, ...args],
    env,
  };
}
