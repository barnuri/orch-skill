/** The run overview from `dispatch.ts run overview <run> --json`. Mirrors skills/orch/core/commands/overview.ts (RunOverview). */
export interface OverviewRepo { repo: string; remote: string | null; url: string | null; nodes: string[]; commits: number }
export interface OverviewCommit { repo: string; sha: string; subject: string }
export interface OverviewPull { repo: string; url: string; number?: number | null; title?: string | null; state?: string | null; branch?: string | null }
export interface OverviewCount { name: string; nodes: number }
export interface OverviewNode { id: string; label: string; status: string; profile: string; model: string; repo: string; skills: string[] }
export interface OverviewHandoff { id: string; status: string; state: "yes" | "empty" | "missing"; bytes: number; file: string }

export interface RunOverview {
  run_id: string;
  title: string;
  description: string | null;
  status: string;
  started: string | null;
  finished: string | null;
  generated_at: string;
  build: { sha: string; deployedAt: string | null } | null;
  node_count: number;
  repos: OverviewRepo[];
  commits: OverviewCommit[];
  direct_commits: Array<{ repo: string; sha: string; subject: string; url: string }>;
  pull_requests: OverviewPull[];
  pull_requests_unavailable: string[];
  pull_requests_pending?: boolean;
  models: OverviewCount[];
  skills: OverviewCount[];
  nodes: OverviewNode[];
  handoffs: OverviewHandoff[];
  session_facts: import("../overview/types").OverviewFactsInput;
}
