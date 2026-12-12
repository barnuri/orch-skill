import { useEffect, useState } from "react";
import { useGitHubApp, useGitHubInstallations, useGitHubRepositories } from "../../api/queries";
import { readRepoPolicy } from "./sandbox-state";

export interface SandboxRepo {
  readonly full_name: string;
  readonly visibility: "private" | "public";
}

export type Privacy = "no-train" | "any";

/** The default privacy of a repo and the reason, shown next to the form so the choice is never silent. */
export function defaultPrivacy(repo: SandboxRepo): { readonly value: Privacy; readonly reason: string } {
  if (repo.visibility === "private") {
    return { value: "no-train", reason: "Private repository: only models that do not train on prompts." };
  }
  if (readRepoPolicy(repo.full_name) === "no-train") {
    return { value: "no-train", reason: "You set this repository to no-train on the Repos page." };
  }
  return { value: "any", reason: "Public repository: any model may be used." };
}

/** The repositories selected for the sandbox (the allow-list), read from the GitHub App installation. */
export function useSandboxRepos(): { readonly state: "loading" | "error" | "empty" | "ready"; readonly message: string; readonly repos: readonly SandboxRepo[]; readonly refetch: () => void } {
  const app = useGitHubApp();
  const installations = useGitHubInstallations(app.data?.has_user_token === true);
  const [installationId, setInstallationId] = useState<number | null>(null);
  const repositories = useGitHubRepositories(installationId);
  useEffect(() => {
    const first = installations.data?.items[0];
    if (installationId === null && first !== undefined) setInstallationId(first.id);
  }, [installationId, installations.data]);
  const refetch = (): void => {
    void app.refetch();
    void installations.refetch();
    void repositories.refetch();
  };
  const error = app.error ?? installations.error ?? repositories.error;
  if (error !== null) return { state: "error", message: error.message, repos: [], refetch };
  const waiting = app.isPending || (app.data?.has_user_token === true && (installations.isPending || repositories.isPending));
  if (waiting) return { state: "loading", message: "", repos: [], refetch };
  const repos = (repositories.data?.available ?? []).filter((repo) => repo.selected).map((repo) => ({ full_name: repo.full_name, visibility: repo.visibility }));
  return repos.length === 0
    ? { state: "empty", message: "Select at least one repository on the Repos page first.", repos, refetch }
    : { state: "ready", message: "", repos, refetch };
}
