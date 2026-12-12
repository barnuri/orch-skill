import type { TlsRuntime } from "../tls/manager";
import type { SandboxVisibility } from "../sandbox/sandbox-access";
import type { OrchPaths } from "./orch-paths";

export interface ServerContext {
  paths: OrchPaths;
  bindHost: string;
  port?: number;
  hostname: string;
  tokenDigest: Uint8Array;
  requireToken: boolean;
  requireRemoteToken: boolean;
  harnesses: readonly string[];
  outcomes: readonly string[];
  tls?: TlsRuntime;
  httpsPort?: number;
  secureLinkHint?: boolean;
  githubEndpoints?: { apiBaseUrl: string; webBaseUrl: string };
  agentSandboxUrl?: string;
  sandboxAccess?: SandboxVisibility;
}
