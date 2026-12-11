export interface GitHubTokenValidation {
  readonly valid: boolean;
  readonly account: string | null;
  readonly repositories: string[];
  readonly permissions: Array<{ readonly name: string; readonly access: "none" | "read" | "write" }>;
  readonly extra_permissions: string[];
  readonly warnings: string[];
  readonly checked_at: string;
}
