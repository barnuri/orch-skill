import { expect, test } from "bun:test";
import { EXTERNAL_LOGINS, externalLoginCommand } from "./external-login";

test("each agent logs in with its own CLI and locks its directory", () => {
  for (const [harness, def] of Object.entries(EXTERNAL_LOGINS)) {
    const command = externalLoginCommand(harness, "login");
    expect(command).toContain(def.login);
    expect(command).toContain(`chmod -R go-rwx ${def.dir}`);
    expect(command).toContain("XDG_CONFIG_HOME=/home/agent/.config");
  }
});

test("devin uses the manual token flow", () => {
  expect(externalLoginCommand("devin", "login")).toContain("--force-manual-token-flow");
});

test("status prints only a sanitised line and never a token file", () => {
  const command = externalLoginCommand("kiro", "status");
  expect(command).toContain("COPILOT_STATUS");
  expect(command).toContain("tr -cd");
  expect(command).not.toMatch(/cat /);
});

test("logout removes the login folder content and reports signed out", () => {
  const command = externalLoginCommand("cursor", "logout");
  expect(command).toContain("rm -rf /home/agent/.config/cursor/*");
  expect(command).toContain('"signedIn":false');
});

test("an unknown agent throws", () => {
  expect(() => externalLoginCommand("jules", "login")).toThrow();
});
