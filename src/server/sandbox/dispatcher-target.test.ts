import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { StatusSourceRegistry } from "../health/status-sources";
import { TempHome } from "../test-support/temp-home";
import { resolveDispatcherTarget, SandboxNotConfiguredError, statusTokenFile } from "./dispatcher-target";

const VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";
let home: TempHome;

beforeEach(() => {
  home = TempHome.create();
  new StatusSourceRegistry(home.path).create({ id: "agent-dispatcher", name: "agent-sandbox", url: "http://127.0.0.1:9/status", headers_from_env: { Authorization: VARIABLE } });
});
afterEach(() => home.dispose());

function writeToken(text: string): void {
  const file = statusTokenFile(home.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o600 });
}

describe("resolveDispatcherTarget token", () => {
  test("reads the token file when the variable is unset", () => {
    writeToken("file-token\n");
    expect(resolveDispatcherTarget(home.path, {}).authorization).toBe("Bearer file-token");
  });

  test("the variable wins over the file", () => {
    writeToken("file-token");
    expect(resolveDispatcherTarget(home.path, { [VARIABLE]: "env-token" }).authorization).toBe("Bearer env-token");
  });

  test("neither set: not configured, naming the file path", () => {
    expect(() => resolveDispatcherTarget(home.path, {})).toThrow(SandboxNotConfiguredError);
    expect(() => resolveDispatcherTarget(home.path, {})).toThrow(statusTokenFile(home.path));
  });
});
