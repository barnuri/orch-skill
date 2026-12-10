import { test, expect } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";

const REPO = join(import.meta.dir, "..", "..", "..", "..");
const ci = readFileSync(join(REPO, ".github", "workflows", "ci.yml"), "utf8");

function jobBlock(name: string): string {
  const match = ci.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:\\n|$(?![\\s\\S]))`, "m"));
  expect(match).not.toBeNull();
  return match?.[0] ?? "";
}

test("ci.yml has GitHub-hosted docker-smoke and windows jobs", () => {
  expect(jobBlock("docker-smoke")).toMatch(/^ {4}runs-on: ubuntu-latest$/m);
  expect(jobBlock("windows")).toMatch(/^ {4}runs-on: windows-latest$/m);
});

test("docker-smoke builds the root Dockerfile, starts it and publishes 6724", () => {
  const dockerSmoke = jobBlock("docker-smoke");
  expect(dockerSmoke).toContain("docker build -t orch-headless:ci .");
  expect(dockerSmoke).toContain("docker run -d --name orch-smoke -p 6724:6724 orch-headless:ci");
});

test("docker-smoke fails unless HTTP 200 arrives on port 6724", () => {
  const dockerSmoke = jobBlock("docker-smoke");
  expect(dockerSmoke).toContain("http://127.0.0.1:6724/");
  expect(dockerSmoke).toContain("-w '%{http_code}'");
  expect(dockerSmoke).toMatch(/if \[ "\$code" = "200" \]; then\n\s+echo "HTTP 200[^"]*"\n\s+exit 0/);
  expect(dockerSmoke).toMatch(/exit 1\n\s+- name: stop container/);
});
