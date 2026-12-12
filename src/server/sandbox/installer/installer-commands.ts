import { join } from "node:path";

export interface InstallerCommand {
  readonly argv: readonly string[];
  readonly cwd: string;
}

export interface InstallerCommands {
  /** Prints the plan and changes nothing. */
  check(): InstallerCommand;
  /** Windows only: prints the NEXT STEP line of info.ps1. */
  info(): InstallerCommand | null;
  /** The real install, with the same flags as the check. */
  apply(): InstallerCommand;
}

function powershell(env: Readonly<Record<string, string | undefined>>): string {
  return env.SystemRoot === undefined ? "powershell.exe" : join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/**
 * The installer command lines for one platform. Windows runs `install.ps1` (check: `-InstallDeps
 * -WhatIf -Yes`, apply: `-InstallDeps -Yes`). macOS and Linux run `scripts/bootstrap.ts` (check:
 * `--dry-run`, which prints every command and runs none, apply: no flag). Only `dir` and the fixed
 * script names go into the command line.
 */
export function installerCommands(
  platform: NodeJS.Platform,
  dir: string,
  bun: string = process.execPath,
  env: Readonly<Record<string, string | undefined>> = process.env,
): InstallerCommands {
  if (platform === "win32") {
    const run = (script: string, flags: readonly string[]): InstallerCommand => ({
      argv: [powershell(env), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "scripts", "windows", script), ...flags],
      cwd: dir,
    });
    return {
      check: () => run("install.ps1", ["-InstallDeps", "-WhatIf", "-Yes"]),
      info: () => run("info.ps1", []),
      apply: () => run("install.ps1", ["-InstallDeps", "-Yes"]),
    };
  }
  const run = (flags: readonly string[]): InstallerCommand => ({ argv: [bun, join(dir, "scripts", "bootstrap.ts"), ...flags], cwd: dir });
  return { check: () => run(["--dry-run"]), info: () => null, apply: () => run([]) };
}
