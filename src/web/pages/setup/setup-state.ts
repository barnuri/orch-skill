export type RepoPrivacyPolicy = "no-train" | "all models";

export interface SetupStateApi {
  saveRepoPolicy(repoId: number, policy: RepoPrivacyPolicy): Promise<void>;
}

const repoPolicies = new Map<number, RepoPrivacyPolicy>();
let setupStateApi: SetupStateApi | null = null;

export function configureSetupStateApi(api: SetupStateApi | null): void {
  setupStateApi = api;
}

export function persistRepoPolicy(repoId: number, policy: RepoPrivacyPolicy): void {
  repoPolicies.set(repoId, policy);
  if (setupStateApi !== null) {
    void setupStateApi.saveRepoPolicy(repoId, policy);
  }
}

export function readRepoPolicy(repoId: number): RepoPrivacyPolicy | undefined {
  return repoPolicies.get(repoId);
}
