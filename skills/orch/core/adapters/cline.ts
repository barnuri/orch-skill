import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

export function clineCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "cline",
    argv: ["--json", "--auto-approve", "true", prompt, ...args],
    env,
  };
}
