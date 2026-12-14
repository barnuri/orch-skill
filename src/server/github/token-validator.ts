import type { GitHubTokenValidation } from "../../shared/types/github-token";
import type { GitHubClient } from "./client";

interface GitHubTokenValidatorOptions {
  readonly client: GitHubClient;
  readonly allowedLogin?: string;
}

const DEFAULT_ALLOWED_LOGIN = "barnuri";

export class GitHubTokenValidator {
  private static readonly EXPECTED_PERMISSIONS = new Map([
    ["Metadata", "read"],
    ["Contents", "write"],
    ["Pull requests", "write"],
    ["Issues", "write"],
  ]);

  constructor(private readonly options: GitHubTokenValidatorOptions) {}

  async validate(token: string, repositories: readonly string[]): Promise<GitHubTokenValidation> {
    return this.validateDirectly(token, repositories);
  }

  private async validateDirectly(token: string, repositories: readonly string[]): Promise<GitHubTokenValidation> {
    const allowedLogin = this.options.allowedLogin ?? DEFAULT_ALLOWED_LOGIN;
    const accountValue = await this.options.client.getAuthenticatedUser(token);
    const account = typeof accountValue.login === "string" ? accountValue.login : null;
    const visibleRepositories: string[] = [];
    const permissions = new Map<string, "none" | "read" | "write">();
    const warnings: string[] = [];

    for (const repository of repositories) {
      const paths = [
        ["GET", `/repos/${repository}`],
        ["GET", `/repos/${repository}/issues?per_page=1`],
        ["GET", `/repos/${repository}/pulls?per_page=1`],
        ["HEAD", `/repos/${repository}/contents`],
      ] as const;
      for (const [method, path] of paths) {
        const response = await this.options.client.probe(token, method, path);
        if (response.ok && path === `/repos/${repository}`) {
          visibleRepositories.push(repository);
        }
        GitHubTokenValidator.recordEndpointPermissions(
          permissions,
          response.headers.get("X-Accepted-GitHub-Permissions"),
        );
      }
      // GitHub does not expose fine-grained grants. An empty write is checked for permission before
      // its body: 422 proves write access, 403 proves none. Nothing is created.
      const writes = [
        ["Issues", "POST", `/repos/${repository}/issues`],
        ["Pull requests", "POST", `/repos/${repository}/pulls`],
        ["Contents", "PUT", `/repos/${repository}/contents/.agent-sandbox-permission-probe`],
      ] as const;
      for (const [name, method, path] of writes) {
        if ((await this.options.client.probe(token, method, path)).status === 422) {
          permissions.set(name, "write");
        }
      }
      for (const path of [
        `/repos/${repository}/actions/workflows`,
        `/repos/${repository}/actions/secrets`,
        `/repos/${repository}/hooks`,
        `/repos/${repository}/environments`,
      ]) {
        const response = await this.options.client.probe(token, "GET", path);
        if (response.ok) {
          warnings.push(`${path.split("/").at(-1) ?? path} is unexpectedly accessible.`);
        }
      }
    }

    for (const name of GitHubTokenValidator.EXPECTED_PERMISSIONS.keys()) {
      if (!permissions.has(name)) {
        permissions.set(name, "none");
      }
    }
    if (account !== allowedLogin) {
      warnings.push(`GitHub token login must be ${allowedLogin}.`);
    }
    if (visibleRepositories.length !== repositories.length) {
      warnings.push("The token cannot see every selected repository.");
    }

    const permissionList = [...permissions]
      .map(([name, access]) => ({ name, access }))
      .sort((left, right) => left.name.localeCompare(right.name));
    const extraPermissions = permissionList
      .filter(({ name, access }) => {
        const expected = GitHubTokenValidator.EXPECTED_PERMISSIONS.get(name);
        return expected === undefined || (expected === "read" && access === "write");
      })
      .map(({ name, access }) => `${name} ${access}`);
    if (extraPermissions.length > 0) {
      warnings.push(`GitHub token has extra permissions: ${extraPermissions.join(", ")}.`);
    }

    const missingPermissions = [...GitHubTokenValidator.EXPECTED_PERMISSIONS]
      .filter(([name, expected]) => {
        const actual = permissions.get(name) ?? "none";
        return actual === "none" || (expected === "write" && actual !== "write");
      })
      .map(([name, expected]) => `${name} ${expected}`);
    if (missingPermissions.length > 0) {
      warnings.push(`GitHub did not verify required permissions: ${missingPermissions.join(", ")}.`);
      warnings.push(
        "GitHub does not expose fine-grained PAT grants. Confirm the required permissions in GitHub token settings.",
      );
    }

    return {
      valid:
        account === allowedLogin &&
        visibleRepositories.length === repositories.length &&
        missingPermissions.length === 0,
      account,
      repositories: visibleRepositories,
      permissions: permissionList,
      extra_permissions: extraPermissions,
      warnings,
      checked_at: new Date().toISOString(),
    };
  }

  private static recordEndpointPermissions(target: Map<string, "none" | "read" | "write">, value: string | null): void {
    for (const entry of value?.split(";") ?? []) {
      const match = /^\s*([^=]+)=(read|write)\s*$/i.exec(entry);
      if (!match?.[1] || !match[2]) {
        continue;
      }
      const name = match[1].trim();
      const expected = GitHubTokenValidator.EXPECTED_PERMISSIONS.get(name);
      if (expected === "read") {
        target.set(name, "read");
      } else if (!target.has(name)) {
        target.set(name, "none");
      }
    }
  }
}
