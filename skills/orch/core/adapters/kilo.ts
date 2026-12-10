import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

export function kiloCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "kilo",
    argv: ["run", "--auto", prompt, ...args],
    env,
  };
}
