import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CLI_TS, autoCleanup, runCmd, tempDir } from "../helpers";

autoCleanup();

function home(): string {
  return tempDir("orch-cli-hosts-");
}

test("hosts add, list and remove keep token out of output", () => {
  const dir = home();
  const token = "cli-remote-secret";
  const added = runCmd(["bun", CLI_TS, "hosts", "add", "--id", "desk", "--name", "Desk", "--url", "https://desk.example.ts.net", "--token", token], { home: dir });
  expect(added).toMatchObject({ rc: 0, out: "desk\n", err: "" });

  const list = runCmd(["bun", CLI_TS, "hosts", "list", "--json"], { home: dir });
  expect(list.rc).toBe(0);
  expect(list.out).toContain("token_file");
  expect(list.out).not.toContain(token);
  expect(readFileSync(join(dir, "hosts", "desk.token"), "utf8")).toBe(`${token}\n`);

  expect(runCmd(["bun", CLI_TS, "hosts", "remove", "desk"], { home: dir }).rc).toBe(0);
  expect(runCmd(["bun", CLI_TS, "hosts", "list", "--json"], { home: dir }).out).toBe('{"items":[]}\n');
});

test("hosts add validates required values and never echoes the token on failure", () => {
  const dir = home();
  const token = "should-not-leak";
  const result = runCmd(["bun", CLI_TS, "hosts", "add", "--name", "Bad", "--url", "http://127.0.0.1", "--token", token], { home: dir });
  expect(result.rc).not.toBe(0);
  expect(result.out).not.toContain(token);
  expect(result.err).not.toContain(token);
});
