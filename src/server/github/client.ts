export interface GitHubEndpoints {
  readonly apiBaseUrl: string;
  readonly webBaseUrl: string;
}

export type GitHubFetch = (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;

export interface GitHubClientOptions {
  readonly endpoints?: Partial<GitHubEndpoints>;
  readonly fetchFn?: GitHubFetch;
  readonly timeoutMs?: number;
}

export interface GitHubManifestApp {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly client_id: string;
  readonly client_secret: string;
  readonly pem: string;
  readonly webhook_secret: string | null;
  readonly html_url: string;
}

export interface GitHubDeviceAuthorization {
  readonly device_code: string;
  readonly user_code: string;
  readonly verification_uri: string;
  readonly expires_in: number;
  readonly interval: number;
}

export interface GitHubOAuthToken {
  readonly access_token: string;
  readonly token_type: string;
  readonly scope: string;
  readonly refresh_token: string;
  readonly expires_in: number;
  readonly refresh_token_expires_in: number;
}

const DEFAULT_ENDPOINTS: GitHubEndpoints = {
  apiBaseUrl: "https://api.github.com",
  webBaseUrl: "https://github.com",
};

export class GitHubClient {
  readonly endpoints: GitHubEndpoints;
  private readonly fetchFn: GitHubFetch;
  private readonly timeoutMs: number;

  constructor(options: GitHubClientOptions = {}) {
    this.endpoints = {
      apiBaseUrl: normalizeBaseUrl(options.endpoints?.apiBaseUrl ?? DEFAULT_ENDPOINTS.apiBaseUrl),
      webBaseUrl: normalizeBaseUrl(options.endpoints?.webBaseUrl ?? DEFAULT_ENDPOINTS.webBaseUrl),
    };
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  manifestUrl(owner: string, manifest: object): URL {
    const url = new URL(`${this.endpoints.webBaseUrl}/${encodeURIComponent(owner)}/settings/apps/new`);
    url.searchParams.set("manifest", JSON.stringify(manifest));
    return url;
  }

  async convertManifest(code: string): Promise<GitHubManifestApp> {
    return this.requestJson<GitHubManifestApp>(
      "POST",
      `${this.endpoints.apiBaseUrl}/app-manifests/${encodeURIComponent(code)}/conversions`,
    );
  }

  async startDeviceFlow(clientId: string, scope: string): Promise<GitHubDeviceAuthorization> {
    return this.requestForm<GitHubDeviceAuthorization>("/login/device/code", {
      client_id: clientId,
      scope,
    });
  }

  async pollDeviceFlow(clientId: string, deviceCode: string): Promise<GitHubOAuthToken> {
    return this.requestForm<GitHubOAuthToken>("/login/oauth/access_token", {
      client_id: clientId,
      device_code: deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
  }

  async refreshUserToken(clientId: string, clientSecret: string, refreshToken: string): Promise<GitHubOAuthToken> {
    return this.requestForm<GitHubOAuthToken>("/login/oauth/access_token", {
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
  }

  async listUserInstallations(token: string): Promise<unknown[]> {
    return this.requestAllPages<{ installations?: unknown[] } | unknown[]>(
      `${this.endpoints.apiBaseUrl}/user/installations?per_page=100`,
      token,
      (body) => (Array.isArray(body) ? body : (body.installations ?? [])),
    );
  }

  async listInstallationRepositories(token: string, installationId: number): Promise<unknown[]> {
    return this.requestAllPages<{ repositories: unknown[] }>(
      `${this.endpoints.apiBaseUrl}/user/installations/${installationId}/repositories?per_page=100`,
      token,
      (body) => body.repositories ?? [],
    );
  }

  async listUserRepositories(token: string): Promise<unknown[]> {
    return this.requestAllPages<unknown[]>(
      `${this.endpoints.apiBaseUrl}/user/repos?per_page=100`,
      token,
      (body) => body,
    );
  }

  async addInstallationRepository(token: string, installationId: number, repositoryId: number): Promise<void> {
    await this.request(
      "PUT",
      `${this.endpoints.apiBaseUrl}/user/installations/${installationId}/repositories/${repositoryId}`,
      token,
    );
  }

  async removeInstallationRepository(token: string, installationId: number, repositoryId: number): Promise<void> {
    await this.request(
      "DELETE",
      `${this.endpoints.apiBaseUrl}/user/installations/${installationId}/repositories/${repositoryId}`,
      token,
    );
  }

  async probe(token: string, method: "GET" | "HEAD" | "POST" | "PUT", path: string): Promise<Response> {
    const write = method === "POST" || method === "PUT";
    try {
      return await this.request(
        method,
        `${this.endpoints.apiBaseUrl}${path}`,
        token,
        write ? { "content-type": "application/json" } : {},
        write ? "{}" : undefined,
      );
    } catch (error) {
      if (!(error instanceof GitHubRequestError) || error.status === 0) {
        throw error;
      }
      return new Response(null, { status: error.status });
    }
  }

  async getAuthenticatedUser(token: string): Promise<{ login?: unknown }> {
    return this.requestJson<{ login?: unknown }>("GET", `${this.endpoints.apiBaseUrl}/user`, token);
  }

  async checkRuleset(token: string, owner: string, repo: string, branch: string): Promise<unknown[]> {
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/rules/branches/${encodeURIComponent(branch)}`;
    return this.requestJson<unknown[]>("GET", `${this.endpoints.apiBaseUrl}${path}`, token);
  }

  private async requestAllPages<T>(
    initialUrl: string,
    token: string,
    items: (body: T) => unknown[],
  ): Promise<unknown[]> {
    const values: unknown[] = [];
    let url: string | null = initialUrl;
    for (let page = 0; url !== null && page < 100; page += 1) {
      const response = await this.request("GET", url, token);
      values.push(...items((await response.json()) as T));
      const next = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
      url = next ?? null;
    }
    return values;
  }

  private async requestForm<T>(path: string, body: Record<string, string>): Promise<T> {
    return this.requestJson<T>(
      "POST",
      `${this.endpoints.webBaseUrl}${path}`,
      undefined,
      {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      new URLSearchParams(body).toString(),
    );
  }

  private async requestJson<T>(
    method: string,
    url: string,
    token?: string,
    extraHeaders: Record<string, string> = {},
    body?: string,
  ): Promise<T> {
    const response = await this.request(method, url, token, extraHeaders, body);
    return response.json() as Promise<T>;
  }

  private async request(
    method: string,
    url: string,
    token?: string,
    extraHeaders: Record<string, string> = {},
    body?: string,
  ): Promise<Response> {
    const headers = new Headers(extraHeaders);
    headers.set("accept", headers.get("accept") ?? "application/vnd.github+json");
    headers.set("x-github-api-version", "2022-11-28");
    if (token !== undefined) {
      headers.set("authorization", `Bearer ${token}`);
    }
    if (body !== undefined) {
      headers.set("content-length", String(new TextEncoder().encode(body).byteLength));
    }

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new GitHubRequestError("GitHub request failed", 0, error);
    }
    if (response.ok) {
      return response;
    }
    throw new GitHubRequestError(`GitHub request failed with status ${response.status}`, response.status);
  }
}

export class GitHubRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    options?: unknown,
  ) {
    super(message, options instanceof Error ? { cause: options } : undefined);
    this.name = "GitHubRequestError";
  }
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}
