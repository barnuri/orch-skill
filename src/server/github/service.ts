import type {
  GitHubAppStatus,
  GitHubDeviceFlowStart,
  GitHubInstallation,
  GitHubManifestStart,
  GitHubRepositoriesEnvelope,
  GitHubRepository,
  GitHubRulesetPlanResult,
} from "../../shared/types/github";
import type { GitHubTokenValidation } from "../../shared/types/github-token";
import { GitHubClient, GitHubRequestError } from "./client";
import { GitHubTokenValidator } from "./token-validator";
import { buildGitHubAppManifest } from "./manifest";
import { buildRepositoryRulesetPlan, ghxApplyCommand } from "./rulesets";
import { GitHubCredentialStore } from "./store";

interface InstallationPayload {
  readonly id: number;
  readonly account?: { login?: string; type?: string };
  readonly repository_selection?: string;
  readonly permissions?: Record<string, string>;
}

interface RepositoryPayload {
  readonly id: number;
  readonly name: string;
  readonly full_name: string;
  readonly private: boolean;
  readonly default_branch: string;
  readonly updated_at: string | null;
}

export interface GitHubServiceOptions {
  readonly home: string;
  readonly client?: GitHubClient;
  readonly publicBaseUrl?: string;
}

export class GitHubService {
  private readonly client: GitHubClient;
  private readonly store: GitHubCredentialStore;
  private readonly publicBaseUrl: string;

  constructor(options: GitHubServiceOptions) {
    this.client = options.client ?? new GitHubClient();
    this.store = new GitHubCredentialStore(options.home);
    this.publicBaseUrl = options.publicBaseUrl ?? "http://127.0.0.1:6724";
  }

  validateToken(token: string, repositories: readonly string[]): Promise<GitHubTokenValidation> {
    return new GitHubTokenValidator({ client: this.client, allowedLogin: "barnuri" }).validate(token, repositories);
  }

  status(): GitHubAppStatus {
    const credentials = this.store.read();
    const manifest = this.manifest();
    return {
      configured: credentials !== null,
      id: credentials?.app.id ?? null,
      slug: credentials?.app.slug ?? null,
      name: credentials?.app.name ?? null,
      html_url: credentials?.app.html_url ?? null,
      has_user_token: credentials?.token !== null,
      manifest,
    };
  }

  startManifest(owner: string): GitHubManifestStart {
    const manifest = this.manifest();
    return {
      url: this.client.manifestUrl(owner, manifest).toString(),
      manifest,
      callback_url: `${this.publicBaseUrl}/api/github/app/callback`,
    };
  }

  async completeManifest(code: string): Promise<GitHubAppStatus> {
    this.store.saveApp(await this.client.convertManifest(code));
    return this.status();
  }

  async startUserAuthorization(): Promise<GitHubDeviceFlowStart> {
    const app = this.requireCredentials().app;
    const device = await this.client.startDeviceFlow(app.client_id, "read:user user:email repo");
    const authorizationId = crypto.randomUUID();
    this.store.saveDeviceFlow({
      authorization_id: authorizationId,
      device_code: device.device_code,
      client_id: app.client_id,
      expires_at: new Date(Date.now() + device.expires_in * 1000).toISOString(),
    });
    return {
      authorization_id: authorizationId,
      user_code: device.user_code,
      verification_uri: device.verification_uri,
      expires_in: device.expires_in,
      interval: device.interval,
    };
  }

  async completeUserAuthorization(authorizationId: string): Promise<GitHubAppStatus> {
    const credentials = this.requireCredentials();
    const flow = credentials.device_flow;
    if (flow === null || flow.authorization_id !== authorizationId || Date.parse(flow.expires_at) <= Date.now()) {
      throw new Error("GitHub authorization expired. Start authorization again");
    }
    this.store.saveToken(await this.client.pollDeviceFlow(flow.client_id, flow.device_code));
    return this.status();
  }

  async installations(): Promise<GitHubInstallation[]> {
    const token = await this.userToken();
    const values = await this.client.listUserInstallations(token);
    return values.map((value) => {
      const item = value as InstallationPayload;
      return {
        id: item.id,
        account: item.account?.login ?? "unknown",
        account_type: item.account?.type ?? "unknown",
        repository_selection: item.repository_selection ?? "selected",
        permissions: item.permissions ?? {},
      };
    });
  }

  async repositories(installationId: number): Promise<GitHubRepositoriesEnvelope> {
    const token = await this.userToken();
    const installation = (await this.installations()).find((item) => item.id === installationId);
    if (installation === undefined) {
      throw new Error("GitHub installation was not found");
    }
    const [availableValues, selectedValues] = await Promise.all([
      this.client.listUserRepositories(token),
      this.client.listInstallationRepositories(token, installationId),
    ]);
    const scopedAvailable = availableValues.filter(
      (value) => (value as RepositoryPayload).full_name.split("/")[0] === installation.account,
    );
    const scopedSelected = selectedValues.filter(
      (value) => (value as RepositoryPayload).full_name.split("/")[0] === installation.account,
    );
    const selectedIds = new Set(scopedSelected.map((value) => (value as RepositoryPayload).id));
    const selected = scopedSelected.map((value) => this.repository(value as RepositoryPayload, true));
    const available = scopedAvailable.map((value) =>
      this.repository(value as RepositoryPayload, selectedIds.has((value as RepositoryPayload).id)),
    );
    await Promise.all([...selected, ...available].map(async (repo) => this.setRulesetState(repo, token)));
    return { installation_id: installationId, available, selected };
  }

  async addRepository(installationId: number, repositoryId: number): Promise<void> {
    await this.client.addInstallationRepository(await this.userToken(), installationId, repositoryId);
  }

  async removeRepository(installationId: number, repositoryId: number): Promise<void> {
    await this.client.removeInstallationRepository(await this.userToken(), installationId, repositoryId);
  }

  rulesetPlan(owner: string, repo: string, defaultBranch: string): GitHubRulesetPlanResult {
    const plan = buildRepositoryRulesetPlan({ owner, repo, defaultBranch });
    return {
      owner: plan.owner,
      repo: plan.repo,
      can_apply_as_app: false,
      ruleset: plan.ruleset as Record<string, unknown>,
      commands: plan.commands.map((command) => ({
        label: command.label,
        command: ghxApplyCommand(command, JSON.stringify(command.body)),
      })),
    };
  }

  private manifest(): Record<string, unknown> {
    const setupUrl = `${this.publicBaseUrl}/#/sandbox/github`;
    return buildGitHubAppManifest({
      name: "orch-agent",
      owner: "barnuri",
      callbackUrl: `${this.publicBaseUrl}/api/github/app/callback`,
      setupUrl,
    }) as Record<string, unknown>;
  }

  private requireCredentials() {
    const credentials = this.store.read();
    if (credentials === null) {
      throw new Error("GitHub App is not configured");
    }
    return credentials;
  }

  private async userToken(): Promise<string> {
    const credentials = this.requireCredentials();
    if (credentials.token === null) {
      throw new Error("Authorize the GitHub App user first");
    }
    const token = credentials.token;
    const expiresAt = Date.parse(token.issued_at) + token.expires_in * 1000;
    if (expiresAt > Date.now() + 60_000) {
      return token.access_token;
    }
    if (token.refresh_token.length === 0) {
      throw new Error("Authorize the GitHub App user again");
    }
    const refreshed = await this.client.refreshUserToken(
      credentials.app.client_id,
      credentials.app.client_secret,
      token.refresh_token,
    );
    this.store.saveToken(refreshed);
    return refreshed.access_token;
  }

  private repository(value: RepositoryPayload, selected: boolean): GitHubRepository {
    return {
      id: value.id,
      name: value.name,
      full_name: value.full_name,
      visibility: value.private ? "private" : "public",
      default_branch: value.default_branch,
      updated_at: value.updated_at,
      ruleset: "missing",
      selected,
    };
  }

  private async setRulesetState(repository: GitHubRepository, token: string): Promise<void> {
    const [owner, repo] = repository.full_name.split("/");
    if (owner === undefined || repo === undefined) {
      repository.ruleset = "unavailable";
      return;
    }
    try {
      const rules = await this.client.checkRuleset(token, owner, repo, repository.default_branch);
      repository.ruleset = rules.length === 0 ? "missing" : "active";
    } catch (error: unknown) {
      repository.ruleset = error instanceof GitHubRequestError && error.status === 404 ? "missing" : "unavailable";
    }
  }
}
