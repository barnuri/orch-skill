import { InstallerRunner } from "./installer-runner";
import { installerCommands } from "./installer-commands";
import { probeStack, spawnStackCommand } from "./stack-probe";
import { resolveInstallerConfig, type InstallerConfig } from "./installer-config";

const runners = new Map<string, InstallerRunner>();

/** `ghx` when installed, else `gh`: fetches a private installer repo with the local login of the owner. */
function cloneCommand(config: InstallerConfig): { argv: readonly string[]; cwd: string } {
  const tool = Bun.which("ghx") !== null ? "ghx" : "gh";
  return { argv: [tool, "repo", "clone", config.repo, config.dir], cwd: process.cwd() };
}

/** One runner per orch home for the whole process, so every listener shares one lock and one state. */
export function sharedInstaller(home: string): InstallerRunner {
  const known = runners.get(home);
  if (known !== undefined) return known;
  const config = resolveInstallerConfig(home);
  const runner = new InstallerRunner({ home, config, commands: installerCommands(process.platform, config.dir), clone: cloneCommand,
    probe: () => probeStack(spawnStackCommand, "agent-sandbox", "agent-system"),
  });
  runners.set(home, runner);
  return runner;
}
