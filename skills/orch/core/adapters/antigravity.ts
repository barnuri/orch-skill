import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

export function antigravityCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "agy",
    argv: ["-p", prompt, "--output-format", "json", ...args],
    env,
  };
}
