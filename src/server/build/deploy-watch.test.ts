import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deployGateArgs } from "./deploy-watch";

const dirs: string[] = [];
const home = (settings?: object): string => {
  const d = mkdtempSync(join(tmpdir(), "orch-gate-"));
  dirs.push(d);
  if (settings) writeFileSync(join(d, "profiles.json"), JSON.stringify({ settings }));
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

test("default gate is local: deploy.ts runs with --skip-checks", () => {
  expect(deployGateArgs(home())).toEqual(["--skip-checks"]);
  expect(deployGateArgs(home({}))).toEqual(["--skip-checks"]);
});

test("deploy_gate github waits for the GitHub checks", () => {
  expect(deployGateArgs(home({ deploy_gate: "github" }))).toEqual([]);
});

test("an unreadable profiles.json falls back to the local gate", () => {
  const d = home();
  writeFileSync(join(d, "profiles.json"), "{nope");
  expect(deployGateArgs(d)).toEqual(["--skip-checks"]);
});
