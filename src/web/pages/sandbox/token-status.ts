export type TokenAccess = "none" | "read" | "write";

export interface TokenPermission {
  readonly name: string;
  readonly access: TokenAccess;
}

export interface TokenStatus {
  /** Null when the dispatcher did not report it. */
  readonly patValid: boolean | null;
  readonly account: string;
  readonly repositories: readonly string[];
  readonly permissions: readonly TokenPermission[];
  readonly warnings: readonly string[];
}

const GRANTED_NOT_WANTED = /unexpectedly accessible/;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string"))] : [];
}

/** The dispatcher token as `/status` reports it: login, visible repositories, permissions and pat_valid. */
export function readTokenStatus(metrics: Readonly<Record<string, unknown>>): TokenStatus | null {
  const github = record(metrics.github);
  if (github === null) return null;
  const permissions = Array.isArray(github.permissions)
    ? github.permissions.flatMap((item): TokenPermission[] => {
        const entry = record(item);
        const access = entry?.access;
        return typeof entry?.name === "string" && (access === "none" || access === "read" || access === "write") ? [{ name: entry.name, access }] : [];
      })
    : [];
  return {
    patValid: typeof metrics.pat_valid === "boolean" ? metrics.pat_valid : null,
    account: typeof github.account === "string" ? github.account : "",
    repositories: strings(github.repositories),
    permissions,
    warnings: strings(github.warnings),
  };
}

/** The four endpoints that must answer 403. The validator warns about each one that does not. */
export const FORBIDDEN_ENDPOINTS = ["Actions workflows", "Actions secrets", "Webhooks", "Environments"] as const;

/** True when no probe found Actions, Secrets, Webhooks or Environments reachable. */
export function forbiddenProbesPassed(warnings: readonly string[]): boolean {
  return !warnings.some((warning) => GRANTED_NOT_WANTED.test(warning));
}
