import { existsSync, mkdirSync, statSync } from "node:fs";
import type { Env } from "./spawn.ts";
import { orchHome } from "../state/home.ts";

/** The model value of the Copilot Free profile: the Free plan picks the model itself. */
export const COPILOT_AUTO_MODEL = "auto";

/**
 * Copilot Free (the account-bound free plan, signed in by `copilot login --device-code`) takes
 * automatic model selection only, so `--model auto` is dropped. The run is headless: `-s` prints the
 * answer only, `--no-ask-user` stops questions, `--no-auto-update` keeps the pinned binary,
 * `--allow-all-tools` lets it edit and run commands inside the cloned workspace (no
 * `--allow-all-paths`: it stays in the working directory). `--add-dir` grants only the node out folder and the orch
 * home: without them the handoff and `node result` sit outside the allowed paths, so the job ends with no handoff. Source: docs.github.com
 * copilot-cli-programmatic-reference, read 2026-12-15. Text output, because the JSONL schema is unverified.
 */
export function isCopilotFree(args: readonly string[], env: Env): boolean {
  if (env.ORCH_COPILOT_FREE === "1") return true;
  // A profile dispatch decides by the profile model: copilot-auto (paid Auto routing) also sends `--model auto`.
  if (env.ORCH_COPILOT_FREE === "0") return false;
  const at = args.indexOf("--model");
  return at >= 0 && args[at + 1] === COPILOT_AUTO_MODEL;
}

/** The folders a node must write outside its workspace: the handoff folder and the orch home (`node result`). */
export function copilotNodeDirs(env: Env): string[] {
  // The node out folder may not exist yet: Copilot's path guard then refuses the mkdir, and no handoff is written.
  if (env.ORCH_NODE_OUT) {
    try {
      mkdirSync(env.ORCH_NODE_OUT, { recursive: true });
    } catch {
      // unwritable: leave it out, the filter below drops it
    }
  }
  const dirs = [env.ORCH_NODE_OUT, orchHome(env as NodeJS.ProcessEnv)].filter((dir): dir is string => typeof dir === "string" && dir !== "");
  return [...new Set(dirs)].filter((dir) => existsSync(dir) && statSync(dir).isDirectory());
}

export function copilotFreeArgv(prompt: string, args: readonly string[], dirs: readonly string[] = []): string[] {
  const rest: string[] = dirs.map((dir) => `--add-dir=${dir}`);
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--model" && args[index + 1] === COPILOT_AUTO_MODEL) {
      index += 1;
      continue;
    }
    rest.push(args[index] as string);
  }
  return ["-p", prompt, "-s", "--no-ask-user", "--no-auto-update", "--allow-all-tools", ...rest];
}
