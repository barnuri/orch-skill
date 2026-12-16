import type { FreeKeyProviderId } from "../../shared/free-key-providers";
import type { ServerContext } from "../types/server-context";
import { JulesKeyWriter, bunKubectl } from "../logins/jules-key-writer";
import { resolveInstallerConfig } from "../sandbox/installer/installer-config";
import { defaultFreeKeys } from "../sandbox/free-keys/default-free-keys";
import { defaultRanking } from "../sandbox/ranking/default-ranking";
import { CredentialAgentService } from "./credential-agent";
import { recordLogin } from "./setup-status";

/** The agent of this host: the installer's agent-sandbox checkout, and each card's own save path. */
export function defaultCredentialAgent(ctx: ServerContext): CredentialAgentService {
  const home = ctx.paths.home;
  return new CredentialAgentService({
    home,
    repoDir: () => resolveInstallerConfig(home).dir,
    recordLogin: (id, ok) => recordLogin(home, id, ok),
    publish: async (item, key) => {
      if (item.save === "jules-key") return new JulesKeyWriter(bunKubectl).save(key);
      if (item.save === "ranking-key") { await (ctx.ranking ?? defaultRanking(ctx)).saveKey(item.id, key); return; }
      const res = await (ctx.freeKeys ?? defaultFreeKeys(ctx)).importKeys({ items: [{ provider: item.id as FreeKeyProviderId, key }] });
      const r = res.results[0]?.status;
      if (r !== "saved" && r !== "duplicate") throw new Error(`the key was not saved (${r ?? "no result"})`);
    },
  });
}
