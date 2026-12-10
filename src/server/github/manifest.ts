export interface GitHubManifestPermissions {
  readonly contents?: "read";
  readonly pull_requests?: "read";
  readonly issues?: "read";
  readonly checks?: "read";
  readonly metadata: "read";
}

export interface GitHubAppManifestInput {
  readonly name: string;
  readonly owner: string;
  readonly callbackUrl: string;
  readonly setupUrl: string;
  readonly webhookUrl?: string;
  readonly permissions?: Partial<GitHubManifestPermissions>;
}

const MINIMAL_PERMISSIONS: GitHubManifestPermissions = {
  contents: "read",
  pull_requests: "read",
  issues: "read",
  metadata: "read",
  checks: "read",
};

export function buildGitHubAppManifest(input: GitHubAppManifestInput): object {
  const overrides = input.permissions ?? {};
  const permissions: GitHubManifestPermissions = {
    ...MINIMAL_PERMISSIONS,
    ...Object.fromEntries(Object.entries(overrides).filter(([key, value]) => key in MINIMAL_PERMISSIONS && value === "read")),
  };
  const manifest: Record<string, unknown> = {
    name: input.name,
    url: input.setupUrl,
    callback_urls: [input.callbackUrl],
    setup_url: input.setupUrl,
    public: false,
    default_permissions: permissions,
    default_events: [],
    request_oauth_on_install: false,
  };
  if (input.webhookUrl === undefined) {
    manifest.hook_attributes = { active: false };
  } else {
    manifest.hook_attributes = { active: true, url: input.webhookUrl };
  }
  return manifest;
}
