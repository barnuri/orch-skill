import { expect, test } from "bun:test";
import { copilotLoginCommand } from "./copilot-login";

test("login runs the device flow, locks the token file and prints status", () => {
  const command = copilotLoginCommand("login");
  expect(command).toContain("copilot login --device-code");
  expect(command).toContain('chmod 600 "$COPILOT_HOME/config.json"');
  expect(command).toContain("COPILOT_HOME=/home/agent/.config/copilot");
});

test("status and logout never print the token file", () => {
  expect(copilotLoginCommand("logout")).toContain('rm -f "$COPILOT_HOME/config.json"');
  for (const action of ["login", "status", "logout"] as const) {
    expect(copilotLoginCommand(action)).not.toMatch(/cat |config\.json\s*\|/);
  }
});

test("the status script output carries no token field", () => {
  const script = Buffer.from(/echo (\S+) \|/.exec(copilotLoginCommand("status"))?.[1] ?? "", "base64").toString("utf8");
  expect(script).toContain("signedIn");
  expect(script).not.toMatch(/out\(\{[^}]*token/);
});
