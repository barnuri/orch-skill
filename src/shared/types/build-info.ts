export interface BuildCommit {
  sha: string;
  subject: string;
  date: string;
  author: string;
}

export interface DeployInfo {
  sha: string | null;
  short: string | null;
  ref: string | null;
  deployed_at: string | null;
  behind: number | null;
  failed: string | null;
  missing: BuildCommit[];
}

export interface UpdateAvailability {
  available: boolean;
  reason: string | null;
  /** True when the host has no deploy checkout yet and Update now runs the one-time setup (the first deploy). */
  setup?: boolean;
  /** The exact command to run on the host by hand when the dashboard cannot do it. */
  command?: string | null;
}

export interface BuildInfo {
  deploy: DeployInfo | null;
  repo_url: string | null;
  orch_version: string | null;
  update: UpdateAvailability;
  boot_at: string;
  boot_head: string | null;
  head: string | null;
  branch: string | null;
  stale: boolean;
  reasons: ("commits" | "files")[];
  missing_commits: BuildCommit[];
  missing_total: number;
  changed_files: { count: number; newest: { path: string; mtime: string }[] };
  uncommitted: { count: number };
  busy: { chats_streaming: number; runs_running: number };
  error: string | null;
}

export interface RestartRefused {
  error: string;
  command: string;
}

export interface DeployChecksSummary {
  host: string;
  waited: string[];
  ignored: { name: string; reason: string }[];
  failed: string[];
  pending: string[];
  retried: string[];
}

export type DeployHistoryState = "deployed" | "failed" | "waiting";

export interface DeployHistoryItem {
  at: string;
  ok: boolean;
  state: DeployHistoryState;
  /** "waiting for <names>" on a waiting entry. */
  waiting: string | null;
  /** Which checks this host waited for, ignored (with the reason) and saw fail; null before checks were recorded. */
  checks: DeployChecksSummary | null;
  sha: string | null;
  short: string | null;
  ref: string | null;
  reason: string | null;
  skipped_checks: string | null;
  skipped_detail: string | null;
  checks_url: string | null;
}

export interface DeployHistory {
  items: DeployHistoryItem[];
}
