import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export const INSTALLER_DIR_ENV = "ORCH_SANDBOX_INSTALLER_DIR";
export const INSTALLER_DIR_FILE = "sandbox-installer-dir";
export const TOKEN_FILE_ENV = "ORCH_SANDBOX_GITHUB_TOKEN_FILE";
export const INSTALLER_REPO = "barnuri/agent-sandbox";

export interface InstallerConfig {
  /** Absolute folder of the agent-sandbox checkout that holds the installer. */
  readonly dir: string;
  /** Local file that holds the GitHub token. Its content is never printed or returned. */
  readonly tokenFile: string;
  readonly repo: string;
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Where the installer lives comes from this server's config only: the environment variable, else
 * `<home>/sandbox-installer-dir`, else `~/.agent-sandbox/repo`. A request never names a path.
 */
export function resolveInstallerConfig(home: string, env: Env = process.env): InstallerConfig {
  const file = join(home, INSTALLER_DIR_FILE);
  const configured = env[INSTALLER_DIR_ENV]?.trim() || (existsSync(file) ? readFileSync(file, "utf8").trim() : "");
  const dir = configured !== "" && isAbsolute(configured) && !configured.includes("\0") ? configured : join(homedir(), ".agent-sandbox", "repo");
  const tokenFile = env[TOKEN_FILE_ENV]?.trim() || join(homedir(), ".agent-sandbox", "secrets", "github-token");
  return { dir, tokenFile, repo: INSTALLER_REPO };
}

/** Reads the token from the local secrets file. Returns "" when the file is missing or empty. */
export function readGithubToken(tokenFile: string): string {
  try {
    return readFileSync(tokenFile, "utf8").trim();
  } catch {
    return "";
  }
}
