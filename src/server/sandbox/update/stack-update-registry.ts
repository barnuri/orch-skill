import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { resolveInstallerConfig } from "../installer/installer-config";
import { BunStackScript } from "./stack-script";
import { AutoUpdater } from "./auto-update";
import { StackUpdateRunner } from "./stack-update-runner";

export const LLM_HUB_DIR_ENV = "ORCH_SANDBOX_LLM_HUB_DIR";
const runners = new Map<string, StackUpdateRunner>();

/** The orch checkout that serves this dashboard: three folders above `src/server/sandbox/update`. */
const ORCH_DIR = resolve(import.meta.dir, "..", "..", "..", "..");

/** The llm-hub checkout: the configured folder, else `~/sandbox/private/llm-hub` when it exists, else the script's own default. */
function llmHubDir(): string | null {
  const configured = process.env[LLM_HUB_DIR_ENV]?.trim();
  if (configured !== undefined && configured !== "") return configured;
  const guess = join(homedir(), "sandbox", "private", "llm-hub");
  return existsSync(guess) ? guess : null;
}

/** One runner per orch home for the whole process. */
export function sharedStackUpdater(home: string): StackUpdateRunner {
  const known = runners.get(home);
  if (known !== undefined) return known;
  const config = resolveInstallerConfig(home);
  const runner = new StackUpdateRunner(home, new BunStackScript({ config, orchSkillDir: ORCH_DIR, llmHubDir: llmHubDir() }));
  runners.set(home, runner);
  return runner;
}

const autos = new Map<string, AutoUpdater>();

/** One auto updater per orch home, on the same runner as the Update button. */
export function sharedAutoUpdater(home: string, runner: StackUpdateRunner = sharedStackUpdater(home)): AutoUpdater {
  const known = autos.get(home);
  if (known !== undefined) return known;
  const auto = new AutoUpdater(home, runner);
  autos.set(home, auto);
  return auto;
}
