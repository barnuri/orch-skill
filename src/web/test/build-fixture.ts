import type { BuildInfo } from "../../shared/types/build-info";

export const SHA = "a".repeat(40);

/** A build state for tests only: up to date unless overridden. */
export const build = (over: Partial<BuildInfo> = {}, deploy: Partial<NonNullable<BuildInfo["deploy"]>> | null = {}): BuildInfo => ({
  deploy: deploy === null ? null : { sha: SHA, short: "aaaaaaa", ref: "origin/master", deployed_at: "2026-12-13T08:15:21.878Z", behind: 0, failed: null, missing: [], ...deploy },
  repo_url: "https://github.com/barnuri/orch-skill",
  orch_version: "1.0.0",
  update: { available: true, reason: null },
  boot_at: "2026-12-13T08:15:30.000Z",
  boot_head: SHA,
  head: SHA,
  branch: "HEAD",
  stale: false,
  reasons: [],
  missing_commits: [],
  missing_total: 0,
  changed_files: { count: 0, newest: [] },
  uncommitted: { count: 0 },
  busy: { chats_streaming: 0, runs_running: 0 },
  error: null,
  ...over,
});

