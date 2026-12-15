import type { ServerContext } from "../../types/server-context";
import { ClusterKeys } from "../free-keys/cluster-keys";
import { resolveSecretsDir, SecretsDirectory } from "../free-keys/secrets-directory";
import { LlmHubProbe } from "../llm-hub-probe";
import { RankingService } from "./ranking-service";
import { RankingStore, resolveRankingDir } from "./ranking-store";

/** The service of this host: its own secrets directory, ranking file and the llm-hub forward. */
export function defaultRanking(ctx: ServerContext): RankingService {
  const dir = resolveSecretsDir();
  const secrets = new SecretsDirectory(dir);
  const probe = ctx.llmHubProbe ?? new LlmHubProbe();
  return new RankingService({ secrets, store: new RankingStore(resolveRankingDir(dir)), cluster: new ClusterKeys(secrets), hubUrl: () => probe.url() });
}
