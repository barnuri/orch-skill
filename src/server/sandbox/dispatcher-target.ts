import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDispatcherSourceId } from "../../shared/sandbox";
import { StatusSourceRegistry } from "../health/status-sources";

export const DEFAULT_TOKEN_VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";

export interface DispatcherTarget {
  readonly baseUrl: string;
  /** The Authorization header value. It stays on the server. */
  readonly authorization: string;
}

/** Token file read when the environment variable is unset: `<home>/secrets/agent-sandbox-status-token` (0600). */
export function statusTokenFile(home: string): string {
  return join(home, "secrets", "agent-sandbox-status-token");
}

function readTokenFile(home: string): string {
  try {
    return readFileSync(statusTokenFile(home), "utf8").trim();
  } catch {
    return "";
  }
}

/** The Authorization value for the dispatcher status probe from the token file, or "" when there is none. */
export function statusTokenAuthorization(home: string): string {
  const raw = readTokenFile(home);
  if (raw === "") return "";
  return /^bearer\s/i.test(raw) ? raw : `Bearer ${raw}`;
}

export class SandboxNotConfiguredError extends Error {}

/**
 * The dispatcher the registered status source points at: its origin without the `/status` path,
 * and the bearer token read from the environment variable the source names for `Authorization`,
 * or from the token file when the variable is unset.
 */
export function resolveDispatcherTarget(home: string, env: Readonly<Record<string, string | undefined>> = process.env): DispatcherTarget {
  const source = new StatusSourceRegistry(home).list().find((item) => item.enabled && isDispatcherSourceId(item.id));
  if (source === undefined) {
    throw new SandboxNotConfiguredError("no agent-sandbox status source is registered");
  }
  const variable = source.headers_from_env.Authorization ?? DEFAULT_TOKEN_VARIABLE;
  const raw = env[variable]?.trim() || readTokenFile(home);
  if (raw === "") {
    throw new SandboxNotConfiguredError(`${variable} is not set on the orch server and ${statusTokenFile(home)} is missing`);
  }
  const url = new URL(source.url);
  return {
    baseUrl: url.origin,
    authorization: /^bearer\s/i.test(raw) ? raw : `Bearer ${raw}`,
  };
}
