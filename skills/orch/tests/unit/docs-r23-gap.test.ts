import { test, expect } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { ORCH_DIR, autoCleanup } from "../helpers";
autoCleanup();

// R23 gap (O22 docs): OpenHands exclusion and reason, and the serve container image, must be documented.
const REPO = join(ORCH_DIR, "..", "..");
const read = (p: string) => readFileSync(join(REPO, p), "utf8");
const readme = read("README.md");

test("README documents the serve container image: build, run, port 6724, serve command", () => {
  expect(readme).toContain("### Serve container image");
  expect(readme).toContain("docker build -t orch-headless .");
  expect(readme).toContain("-p 6724:6724");
  expect(readme).toContain("orch serve --host 0.0.0.0");
  expect(readme).toContain("docker-smoke");
});

test("README names OpenHands, Freebuff and OpenCode Zen as not built, with the reason", () => {
  expect(readme).toMatch(/\*\*OpenHands\*\*: .*no longer actively maintained/);
  expect(readme).toMatch(/\*\*Freebuff\*\*: .*forbid bots and unattended automation/);
  expect(readme).toMatch(/\*\*OpenCode Zen free models\*\*: .*client-locked/);
});

test("profiles-and-models.md gives the OpenHands reason next to the other exclusions", () => {
  expect(read("skills/orch/references/profiles-and-models.md")).toContain(
    "OpenHands has no adapter or profile because its CLI is no longer actively maintained.",
  );
});

test("agent-sandbox-integration.md names decision D29 and points to the serve image", () => {
  const doc = read("skills/orch/references/agent-sandbox-integration.md");
  expect(doc).toContain("GitHub App setup remains an advanced explicit mode");
  expect(doc).toContain("The agent-sandbox dispatcher never calls merge operations");
  expect(doc).toContain("README.md#serve-container-image");
});
