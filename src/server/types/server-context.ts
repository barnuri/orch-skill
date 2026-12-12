import type { TlsRuntime } from "../tls/manager";
import type { SandboxVisibility } from "../sandbox/sandbox-access";
import type { InstallerRunner } from "../sandbox/installer/installer-runner";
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
  /** Runs the agent-sandbox installer for the owner. Tests inject a runner with a fake installer. */
  sandboxInstaller?: InstallerRunner;
}
