import type { RouteSanityPort } from "../sandbox/route-sanity/route-sanity-port";
import type { FreeKeysService } from "../sandbox/free-keys/free-keys-service";
import type { RankingService } from "../sandbox/ranking/ranking-service";
import type { LlmHubProbe } from "../sandbox/llm-hub-probe";
import type { LoginRunner } from "../logins/login-runner";
import type { InstallerRunner } from "../sandbox/installer/installer-runner";
import type { StackUpdateRunner } from "../sandbox/update/stack-update-runner";
import type { SandboxVisibility } from "../sandbox/sandbox-access";
import type { TlsRuntime } from "../tls/manager";

export interface ServerOptions {
  home: string;
  host: string;
  port: number;
  tokenDigest: Uint8Array;
  /** When true, even loopback requests must present the bearer token. */
  requireToken: boolean;
  /** When false, non-loopback peers need no bearer token. */
  requireRemoteToken: boolean;
  harnesses: readonly string[];
  outcomes: readonly string[];
  /** Test seam for the short-lived login Job runner. */
  loginRunner?: LoginRunner;
  /** Test seam for the GitHub API and web endpoints. */
  githubEndpoints?: { apiBaseUrl: string; webBaseUrl: string };
  /** Agent-sandbox dispatcher URL used for server-side token validation. */
  agentSandboxUrl?: string;
  /** Test seam for the owner-only Sandbox decision. */
  sandboxAccess?: SandboxVisibility;
  sandboxInstaller?: InstallerRunner;
  sandboxUpdater?: StackUpdateRunner;
  freeKeys?: FreeKeysService;
  ranking?: RankingService;
  routeSanity?: RouteSanityPort;
  /** Test seam for the llm-hub reachability probe. */
  llmHubProbe?: LlmHubProbe;
  /** Present only when the opt-in HTTPS listener is configured. */
  tls?: TlsRuntime;
  /** The HTTPS port, 0 when off. Only informs /api/server-info; no link is built from it automatically. */
  httpsPort?: number;
  /** Whether the quiet secure-link hint may show. */
  secureLinkHint?: boolean;
}
