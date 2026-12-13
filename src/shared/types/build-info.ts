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

export interface DeployHistoryItem {
  at: string;
  ok: boolean;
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
