import { useQuery } from "@tanstack/react-query";
import type { SandboxRepo } from "../../../shared/dto/sandbox";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import type { NonOk } from "../../api/result";
import { readRepoPolicy } from "./sandbox-state";

export type { SandboxRepo };
export type Privacy = "no-train" | "any";

/** The default privacy of a repo and the reason, shown next to the form so the choice is never silent. */
export function defaultPrivacy(repo: SandboxRepo): { readonly value: Privacy; readonly reason: string } {
  if (repo.privacy === "no-train") {
    return { value: "no-train", reason: "The dispatcher allows only models that do not train on prompts for this repository." };
  }
  if (readRepoPolicy(repo.full_name) === "no-train") {
    return { value: "no-train", reason: "You set this repository to no-train on the Repos page." };
  }
  return { value: "any", reason: "Any model may be used for this repository." };
}

/** The repositories the dispatcher allows (its allow-list), through the orch proxy. */
export function useSandboxRepos(): { readonly state: "loading" | "error" | "empty" | "ready"; readonly message: string; readonly repos: readonly SandboxRepo[]; readonly refetch: () => void } {
  const query = useQuery({
    queryKey: [`${hostQueryKey()}:sandbox-repos`],
    queryFn: async (): Promise<SandboxRepo[]> => {
      const result = await sandboxApi.listRepos();
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
  });
  const refetch = (): void => void query.refetch();
  if (query.error !== null) return { state: "error", message: query.error.message, repos: [], refetch };
  if (query.isPending) return { state: "loading", message: "", repos: [], refetch };
  const repos = query.data ?? [];
  return repos.length === 0
    ? { state: "empty", message: "The dispatcher allow-list is empty. Set UI_API_ALLOWED_REPOS on the dispatcher.", repos, refetch }
    : { state: "ready", message: "", repos, refetch };
}
