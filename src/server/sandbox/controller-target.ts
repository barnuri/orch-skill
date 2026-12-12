import { isControllerSourceId } from "../../shared/sandbox";
import { StatusSourceRegistry } from "../health/status-sources";

export const DEFAULT_TOKEN_VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";

export interface ControllerTarget {
  readonly baseUrl: string;
  /** The Authorization header value. It stays on the server. */
  readonly authorization: string;
}

export class SandboxNotConfiguredError extends Error {}

/**
 * The controller the registered status source points at: its origin without the `/status` path,
 * and the bearer token read from the environment variable the source names for `Authorization`.
 */
export function resolveControllerTarget(home: string, env: Readonly<Record<string, string | undefined>> = process.env): ControllerTarget {
  const source = new StatusSourceRegistry(home).list().find((item) => item.enabled && isControllerSourceId(item.id));
  if (source === undefined) {
    throw new SandboxNotConfiguredError("no agent-sandbox status source is registered");
  }
  const variable = source.headers_from_env.Authorization ?? DEFAULT_TOKEN_VARIABLE;
  const raw = env[variable]?.trim() ?? "";
  if (raw === "") {
    throw new SandboxNotConfiguredError(`${variable} is not set on the orch server`);
  }
  const url = new URL(source.url);
  return {
    baseUrl: url.origin,
    authorization: /^bearer\s/i.test(raw) ? raw : `Bearer ${raw}`,
  };
}
