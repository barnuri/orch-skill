export type GitHubRulesetState = "active" | "missing" | "unavailable";

export interface GitHubAppStatus {
  configured: boolean;
  id: number | null;
  slug: string | null;
  name: string | null;
  html_url: string | null;
  has_user_token: boolean;
  manifest: Record<string, unknown>;
}

export interface GitHubManifestStart {
  url: string;
  manifest: Record<string, unknown>;
  callback_url: string;
}

export interface GitHubInstallation {
  id: number;
  account: string;
  account_type: string;
  repository_selection: string;
  permissions: Record<string, string>;
}

export interface GitHubRepository {
  id: number;
  name: string;
  full_name: string;
  visibility: "private" | "public";
  default_branch: string;
  updated_at: string | null;
  ruleset: GitHubRulesetState;
  selected: boolean;
}

export interface GitHubRepositoriesEnvelope {
  installation_id: number;
  available: GitHubRepository[];
  selected: GitHubRepository[];
}

export interface GitHubRulesetCommand {
  label: string;
  command: string;
}

export interface GitHubRulesetPlanResult {
  owner: string;
  repo: string;
  can_apply_as_app: false;
  ruleset: Record<string, unknown>;
  commands: GitHubRulesetCommand[];
}

export interface GitHubDeviceFlowStart {
  authorization_id: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}
