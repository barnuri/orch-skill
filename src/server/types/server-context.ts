import type { RouteSanityPort } from "../sandbox/route-sanity/route-sanity-port";
import type { FreeKeysService } from "../sandbox/free-keys/free-keys-service";
import type { RankingService } from "../sandbox/ranking/ranking-service";
import type { TlsRuntime } from "../tls/manager";
import type { SandboxVisibility } from "../sandbox/sandbox-access";
import type { InstallerRunner } from "../sandbox/installer/installer-runner";
import type { StackUpdateRunner } from "../sandbox/update/stack-update-runner";
import type { LlmHubProbe } from "../sandbox/llm-hub-probe";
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
  /** Test seam for the llm-hub reachability probe. */
  llmHubProbe?: LlmHubProbe;
  /** Runs the agent-sandbox installer for the owner. Tests inject a runner with a fake installer. */
  sandboxInstaller?: InstallerRunner;
  /** Runs the sandbox stack update for the owner. Tests inject a runner with a fake script. */
  sandboxUpdater?: StackUpdateRunner;
  freeKeys?: FreeKeysService;
  ranking?: RankingService;
  routeSanity?: RouteSanityPort;
}
