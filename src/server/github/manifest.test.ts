import { describe, expect, test } from "bun:test";

import { buildGitHubAppManifest } from "./manifest";

describe("GitHub App manifest", () => {
  test("defaults to the minimal agent permissions", () => {
    const manifest = buildGitHubAppManifest({
      name: "Agent sandbox",
      owner: "barnuri",
      callbackUrl: "http://localhost/callback",
      setupUrl: "http://localhost/setup/github",
    });
    expect(manifest).toMatchObject({
      public: false,
      default_permissions: {
        contents: "read",
        pull_requests: "read",
        issues: "read",
        checks: "read",
        metadata: "read",
      },
      hook_attributes: { active: false },
    });
  });

  test("keeps webhook configuration separate from privileged permissions", () => {
    const manifest = buildGitHubAppManifest({
      name: "Agent sandbox",
      owner: "barnuri",
      callbackUrl: "http://localhost/callback",
      setupUrl: "http://localhost/setup/github",
      webhookUrl: "https://example.test/webhook",
      permissions: { contents: "read" },
    });
    expect(manifest).toMatchObject({
      hook_attributes: { active: true, url: "https://example.test/webhook" },
      default_permissions: { contents: "read", issues: "read" },
    });
  });
});
