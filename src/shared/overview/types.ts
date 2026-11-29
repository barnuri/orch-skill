export interface OverviewUsageInput {
  usd?: number | null;
  tokens?: number | null;
  models?: OverviewModelInput[];
}

export interface OverviewModelInput {
  name: string;
  usd?: number | null;
  tokens?: number | null;
}

export interface OverviewCommitInput {
  sha: string;
  subject: string;
  at?: string | null;
  url?: string | null;
}

export interface OverviewPullRequestInput {
  url: string;
  number?: number | null;
  title?: string | null;
  branch?: string | null;
  state?: string | null;
  ci?: string | null;
  deploy?: string | null;
}

export interface OverviewRepoInput {
  name: string;
  remote?: string | null;
  url?: string | null;
  path?: string | null;
  defaultBranch?: string | null;
  usage?: OverviewUsageInput;
  commits?: OverviewCommitInput[];
  directCommits?: OverviewCommitInput[];
  pullRequests?: OverviewPullRequestInput[];
}

export interface OverviewActivityInput {
  kind: string;
  at: string;
  title: string;
  detail?: string | null;
  repo?: string | null;
}

export interface OverviewQuestionInput {
  question: string;
  answer?: string | null;
  askedAt?: string | null;
  answeredAt?: string | null;
}

export interface OverviewFactsInput {
  schemaVersion: 1;
  id: string;
  title: string;
  description?: string | null;
  status: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  generatedAt?: string | null;
  build?: { sha: string; deployedAt?: string | null } | null;
  usage?: OverviewUsageInput;
  repos?: OverviewRepoInput[];
  skills?: Array<{ name: string; loads?: number }>;
  waiting?: Array<{ label: string; reason: string }>;
  stalled?: Array<{ label: string; reason: string; since?: string | null }>;
  timeline?: OverviewActivityInput[];
  questions?: OverviewQuestionInput[];
}

export interface OverviewModelUsage {
  name: string;
  usd: number | null;
  tokens: number | null;
  costShare: number | null;
}

export interface OverviewUsage {
  usd: number | null;
  tokens: number | null;
  models: OverviewModelUsage[];
}

export interface OverviewRepo {
  name: string;
  displayName: string;
  remote: string | null;
  url: string | null;
  path: string | null;
  defaultBranch: string | null;
  usage: OverviewUsage;
  commits: OverviewCommitInput[];
  directCommits: OverviewCommitInput[];
  pullRequests: OverviewPullRequestInput[];
}

export interface OverviewAttentionItem {
  kind: "failing" | "review" | "question" | "stalled";
  label: string;
  detail: string;
  href: string;
}

export interface OverviewSectionLink {
  id: "repos" | "skills" | "stalled" | "timeline" | "questions";
  label: "Repos" | "Skills" | "Stalled" | "Timeline" | "Q&A";
  count: number;
  href: string;
}

export interface OverviewSummaryPullRequest extends OverviewPullRequestInput {
  repo: string;
  displayRepo: string;
}

export interface OverviewSummaryCommit extends OverviewCommitInput {
  repo: string;
  displayRepo: string;
  url: string;
}

export interface OverviewSummary {
  headline: string;
  stats: Array<{ label: string; value: string }>;
  attention: OverviewAttentionItem[];
  pullRequests: OverviewSummaryPullRequest[];
  directCommits: OverviewSummaryCommit[];
  sections: OverviewSectionLink[];
}

export interface SessionOverviewModel {
  id: string;
  title: string;
  description: string | null;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  generatedAt: string;
  build: { sha: string; deployedAt: string | null } | null;
  totals: {
    repos: number;
    commits: number;
    directCommits: number;
    pullRequests: number;
    usage: OverviewUsage;
  };
  summary: OverviewSummary;
  repos: OverviewRepo[];
  skills: Array<{ name: string; loads: number }>;
  stalled: Array<{ label: string; reason: string; since: string | null }>;
  waiting: Array<{ label: string; reason: string }>;
  timeline: OverviewActivityInput[];
  questions: OverviewQuestionInput[];
}
