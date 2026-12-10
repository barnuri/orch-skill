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
        contents: "write",
        pull_requests: "write",
        issues: "write",
        checks: "read",
        metadata: "read",
      },
      hook_attributes: { active: false },
    });
  });

  test("drops merge, workflow, action, and write permission overrides", () => {
    const manifest = buildGitHubAppManifest({
      name: "Agent sandbox",
      owner: "barnuri",
      callbackUrl: "http://localhost/callback",
      setupUrl: "http://localhost/setup/github",
      permissions: {
        contents: "write",
        workflows: "write",
        actions: "write",
        pull_requests: "write",
        merge: "write",
      } as never,
    });
    expect(manifest).toMatchObject({
      default_permissions: {
        contents: "write",
        pull_requests: "write",
        issues: "write",
        checks: "read",
        metadata: "read",
      },
    });
    expect((manifest as { default_permissions: Record<string, unknown> }).default_permissions).not.toHaveProperty("workflows");
    expect((manifest as { default_permissions: Record<string, unknown> }).default_permissions).not.toHaveProperty("actions");
    expect((manifest as { default_permissions: Record<string, unknown> }).default_permissions).not.toHaveProperty("merge");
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
      default_permissions: { contents: "read", issues: "write" },
    });
  });
});
