import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

export function gooseCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "goose",
    argv: ["run", "--text", prompt, "--no-session", ...args],
    env,
  };
}
