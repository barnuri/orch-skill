import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync } from "node:fs";

import { TempHome } from "../test-support/temp-home";
import { GitHubCredentialStore } from "./store";

const homes: TempHome[] = [];
function home(): TempHome {
  const value = TempHome.create();
  homes.push(value);
  return value;
}
afterEach(() => { for (const value of homes.splice(0)) value.dispose(); });

const app = { id: 7, slug: "orch-agent", name: "orch-agent", client_id: "client", client_secret: "secret", pem: "private-key", webhook_secret: "webhook", html_url: "https://github.test/app" };

describe("GitHubCredentialStore", () => {
  test("stores App and user credentials only in a 0600 server file", () => {
    const testHome = home();
    const store = new GitHubCredentialStore(testHome.path);
    store.saveApp(app);
    store.saveToken({ access_token: "token", token_type: "bearer", scope: "repo", refresh_token: "refresh", expires_in: 60, refresh_token_expires_in: 600 });
    chmodSync(testHome.resolve("github/credentials.json"), 0o644);
    expect(store.read()?.token?.access_token).toBe("token");
    expect(Number.isNaN(Date.parse(store.read()?.token?.issued_at ?? ""))).toBe(false);
    store.saveDeviceFlow({ authorization_id: crypto.randomUUID(), device_code: "server-only-device-code", client_id: "client", expires_at: new Date(Date.now() + 60_000).toISOString() });
    expect(store.read()?.device_flow?.device_code).toBe("server-only-device-code");
    expect(testHome.mode("github/credentials.json")).toBe(0o600);
    expect(testHome.mode("github")).toBe(0o700);
  });

  test("refuses a token before the App exists", () => {
    const store = new GitHubCredentialStore(home().path);
    expect(() => store.saveToken({ access_token: "token", token_type: "bearer", scope: "repo", refresh_token: "refresh", expires_in: 60, refresh_token_expires_in: 600 })).toThrow("Create the GitHub App");
  });
});
