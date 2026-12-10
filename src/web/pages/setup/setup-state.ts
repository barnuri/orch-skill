export type RepoPrivacyPolicy = "no-train" | "all models";

const STORAGE_PREFIX = "orch.setup.repoPolicy:";
const POLICIES: readonly RepoPrivacyPolicy[] = ["no-train", "all models"];

function storage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

/** Saves the privacy override of one repo (keyed by its name) so it survives a reload. */
export function persistRepoPolicy(repo: string, policy: RepoPrivacyPolicy): void {
  storage()?.setItem(STORAGE_PREFIX + repo, policy);
}

/** Reads the saved override of one repo. A value that is not a known policy reads as absent. */
export function readRepoPolicy(repo: string): RepoPrivacyPolicy | undefined {
  const value = storage()?.getItem(STORAGE_PREFIX + repo);
  return POLICIES.find((policy) => policy === value);
}
