#!/usr/bin/env bun

import { readdirSync } from "node:fs";
import { join } from "node:path";

const adapterRoot = join(import.meta.dir, "../skills/orch/tests/adapters");
const included = new Set([
  "opencode-hub-cost.test.ts",
  "opencode-route-proof.test.ts",
  "opencode-usage.test.ts",
  "spawn-k8s.test.ts",
]);
const excluded = new Map([
  ["antigravity.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["batch2.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["amp-grok-dsh-gemini.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["classify-adapters.test.ts", "uses POSIX mkdir and executable PATH shims"],
  ["codex-aider-goose.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["freehand.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["freehand-trust.test.ts", "trust step uses python fcntl (POSIX only); Windows freehand nodes run in the Linux container"],
  ["herdr-runner-jobs.test.ts", "requires Unix sockets, process groups, and Herdr"],
  ["herdr-runner-lost.test.ts", "requires Unix signals, process groups, pgrep, and Herdr"],
  ["herdr-runner-server.test.ts", "requires Unix sockets, process groups, and Herdr"],
  ["kilo-cline.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["llm-hub-native.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["opencode-args.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["opencode-smart-auto-model.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
  ["routing-claude.test.ts", "uses POSIX shell, symlink, and detached-job semantics"],
  ["smart-auto-policy.test.ts", "uses fakeBin POSIX shell executables and PATH shims"],
]);

const tests = readdirSync(adapterRoot).filter((name) => name.endsWith(".test.ts"));
const unknown = tests.filter((name) => !included.has(name) && !excluded.has(name));
if (unknown.length > 0) {
  console.error(`Windows CI is missing platform decisions for: ${unknown.join(", ")}`);
  process.exit(1);
}

for (const [name, reason] of excluded) {
  console.log(`skip ${name}: ${reason}`);
}
console.log(`Windows adapter tests: ${included.size} included, ${excluded.size} excluded by platform`);
