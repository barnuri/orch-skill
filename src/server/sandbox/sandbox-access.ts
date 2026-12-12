import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isDispatcherSourceId } from "../../shared/sandbox";
import { StatusSourceRegistry } from "../health/status-sources";
import { resolveDispatcherTarget } from "./dispatcher-target";

export const OWNER_ENV_VARIABLE = "ORCH_SANDBOX_OWNER";
export const OWNER_FILE = "sandbox-owner";
const LOGIN_TTL_MS = 60_000;
const FAILED_LOGIN_TTL_MS = 15_000;
const GH_TIMEOUT_MS = 5_000;
const GH_COMMANDS = ["ghx", "gh"] as const;

/** Returns the local GitHub login, or null when nobody is logged in or the lookup failed. */
export type LoginReader = () => Promise<string | null>;

/** What the server needs to know: may this host see the Sandbox section? */
export interface SandboxVisibility {
  visible(): Promise<boolean>;
  /** True when this host belongs to the agent-sandbox owner, installed or not. The installer needs this. */
  owner(): Promise<boolean>;
}

export interface SandboxAccessOptions {
  readonly home: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly readLogin?: LoginReader;
  readonly now?: () => number;
}

/** Runs `ghx api user` (then `gh`, when ghx is not installed) and returns the login, or null on any failure. */
export async function readGithubLogin(): Promise<string | null> {
  for (const command of GH_COMMANDS) {
    try {
      const proc = Bun.spawn([command, "api", "user", "--jq", ".login"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: GH_TIMEOUT_MS });
      const out = (await new Response(proc.stdout).text()).trim();
      return (await proc.exited) === 0 && out !== "" ? out : null;
    } catch {
      continue; // the command is not installed: try the next one
    }
  }
  return null;
}

/**
 * Decides on the server whether the Sandbox section exists for this host. It exists only when an
 * agent-sandbox dispatcher is registered AND either its token is set on this server or the local
 * GitHub login equals the configured owner (`ORCH_SANDBOX_OWNER`, else `<home>/sandbox-owner`).
 * No owner configured means the login path never shows it. Every error hides it.
 */
export class SandboxAccess implements SandboxVisibility {
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly readLogin: LoginReader;
  private readonly now: () => number;
  private cached: { readonly login: string | null; readonly until: number } | null = null;
  private pending: Promise<string | null> | null = null;

  constructor(private readonly options: SandboxAccessOptions) {
    this.env = options.env ?? process.env;
    this.readLogin = options.readLogin ?? readGithubLogin;
    this.now = options.now ?? Date.now;
  }

  async visible(): Promise<boolean> {
    try {
      return this.installed() && (await this.owner());
    } catch {
      return false;
    }
  }

  async owner(): Promise<boolean> {
    try {
      if (this.hasToken()) return true;
      const owner = this.configuredOwner();
      if (owner === "") return false;
      const login = await this.login();
      return login !== null && login.toLowerCase() === owner;
    } catch {
      return false;
    }
  }

  private installed(): boolean {
    return new StatusSourceRegistry(this.options.home).list().some((item) => item.enabled && isDispatcherSourceId(item.id));
  }

  private hasToken(): boolean {
    try {
      resolveDispatcherTarget(this.options.home, this.env);
      return true;
    } catch {
      return false;
    }
  }

  private configuredOwner(): string {
    const fromEnv = this.env[OWNER_ENV_VARIABLE]?.trim() ?? "";
    if (fromEnv !== "") return fromEnv.toLowerCase();
    const file = join(this.options.home, OWNER_FILE);
    return existsSync(file) ? readFileSync(file, "utf8").trim().toLowerCase() : "";
  }

  private async login(): Promise<string | null> {
    if (this.cached !== null && this.cached.until > this.now()) return this.cached.login;
    this.pending ??= this.readLogin()
      .catch(() => null)
      .then((login) => {
        this.cached = { login, until: this.now() + (login === null ? FAILED_LOGIN_TTL_MS : LOGIN_TTL_MS) };
        return login;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }
}
