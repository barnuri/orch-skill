import type { ServerContext } from "../../types/server-context";
import { LlmHubProbe } from "../llm-hub-probe";
import { ClusterKeys } from "./cluster-keys";
import { FreeKeysService } from "./free-keys-service";
import { resolveSecretsDir, SecretsDirectory } from "./secrets-directory";

/** The service of this host: its own secrets directory, the minikube cluster and the llm-hub forward. */
export function defaultFreeKeys(ctx: ServerContext): FreeKeysService {
  const secrets = new SecretsDirectory(resolveSecretsDir());
  const probe = ctx.llmHubProbe ?? new LlmHubProbe();
  return new FreeKeysService({ secrets, cluster: new ClusterKeys(secrets), hubUrl: () => probe.url() });
}
