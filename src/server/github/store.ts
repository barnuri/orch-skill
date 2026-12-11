import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { GitHubManifestApp, GitHubOAuthToken } from "./client";

export interface StoredGitHubToken extends GitHubOAuthToken {
  readonly issued_at: string;
}

export interface StoredGitHubDeviceFlow {
  readonly authorization_id: string;
  readonly device_code: string;
  readonly client_id: string;
  readonly expires_at: string;
}

export interface GitHubAppCredentials {
  readonly app: GitHubManifestApp;
  readonly token: StoredGitHubToken | null;
  readonly device_flow: StoredGitHubDeviceFlow | null;
}

export class GitHubCredentialStore {
  private readonly path: string;

  constructor(home: string) {
    this.path = join(home, "github", "credentials.json");
  }

  read(): GitHubAppCredentials | null {
    if (!existsSync(this.path)) {
      return null;
    }
    chmodSync(this.path, 0o600);
    const value: unknown = JSON.parse(readFileSync(this.path, "utf8"));
    if (!isCredentials(value)) {
      throw new Error("GitHub credentials file is invalid");
    }
    return value;
  }

  saveApp(app: GitHubManifestApp): void {
    const current = this.read();
    this.write({ app, token: current?.token ?? null, device_flow: null });
  }

  saveToken(token: GitHubOAuthToken): void {
    const current = this.read();
    if (current === null) {
      throw new Error("Create the GitHub App before saving a user token");
    }
    this.write({ ...current, token: { ...token, issued_at: new Date().toISOString() }, device_flow: null });
  }

  saveDeviceFlow(deviceFlow: StoredGitHubDeviceFlow): void {
    const current = this.read();
    if (current === null) {
      throw new Error("Create the GitHub App before starting authorization");
    }
    this.write({ ...current, device_flow: deviceFlow });
  }

  private write(value: GitHubAppCredentials): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(this.path), 0o700);
    const temporary = `${this.path}.tmp-${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.path);
    chmodSync(this.path, 0o600);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCredentials(value: unknown): value is GitHubAppCredentials {
  if (!isObject(value) || !isObject(value.app)) {
    return false;
  }
  const required = ["id", "slug", "name", "client_id", "client_secret", "pem", "webhook_secret", "html_url"];
  const app = value.app;
  if (required.some((key) => !(key in app))) {
    return false;
  }
  if (!("device_flow" in value) || !(value.device_flow === null || isObject(value.device_flow))) {
    return false;
  }
  return value.token === null || isObject(value.token);
}
