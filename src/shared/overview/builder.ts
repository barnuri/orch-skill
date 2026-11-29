import type {
  OverviewAttentionItem,
  OverviewFactsInput,
  OverviewModelInput,
  OverviewModelUsage,
  OverviewRepo,
  OverviewRepoInput,
  OverviewSummary,
  OverviewUsage,
  SessionOverviewModel,
} from "./types";

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function sumKnown(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0);
}

function buildModels(models: OverviewModelInput[] = []): OverviewModelUsage[] {
  const totals = new Map<string, { usd: Array<number | null>; tokens: Array<number | null> }>();
  for (const model of models) {
    const current = totals.get(model.name) ?? { usd: [], tokens: [] };
    current.usd.push(numberOrNull(model.usd));
    current.tokens.push(numberOrNull(model.tokens));
    totals.set(model.name, current);
  }
  const rows = [...totals].map(([name, values]) => ({
    name,
    usd: sumKnown(values.usd),
    tokens: sumKnown(values.tokens),
    costShare: null,
  }));
  const totalUsd = sumKnown(rows.map((row) => row.usd));
  return rows
    .sort((left, right) => (right.usd ?? -1) - (left.usd ?? -1) || left.name.localeCompare(right.name))
    .map((row) => ({ ...row, costShare: totalUsd && row.usd !== null ? row.usd / totalUsd : null }));
}

function buildUsage(usage: OverviewFactsInput["usage"] = {}): OverviewUsage {
  const models = buildModels(usage?.models);
  return {
    usd: numberOrNull(usage?.usd) ?? sumKnown(models.map((model) => model.usd)),
    tokens: numberOrNull(usage?.tokens) ?? sumKnown(models.map((model) => model.tokens)),
    models,
  };
}

/** The `https://github.com/<org>/<repo>` base of the first GitHub PR or commit URL, when the repo has no remote. */
function githubBase(repo: OverviewRepoInput): string | null {
  const urls = [...(repo.pullRequests ?? []).map((pull) => pull.url), ...(repo.directCommits ?? []).map((commit) => commit.url)];
  for (const url of urls) {
    const match = /^(https:\/\/github\.com\/[^/\s]+\/[^/\s]+)\/(?:pull|commit)\//.exec(url ?? "");
    if (match?.[1]) return match[1];
  }
  return null;
}

function displayName(repo: OverviewRepoInput): string {
  if (!repo.remote) {
    const base = githubBase(repo);
    if (base) return base.split("/").slice(-2).join("/");
  }
  const source = repo.remote ?? repo.name;
  const parts = source.split("/").filter(Boolean);
  if (repo.remote && parts.length >= 3 && (parts[0]?.includes(".") ?? false)) return parts.slice(1).join("/");
  if (!repo.remote && repo.path) return repo.path.split("/").filter(Boolean).pop() ?? repo.name;
  return parts.slice(-2).join("/") || repo.name;
}

function compactNumber(value: number | null): string {
  if (value === null) return "—";
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function compactMoney(value: number | null): string {
  return value === null
    ? "—"
    : `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function isMerged(pull: OverviewRepo["pullRequests"][number]): boolean {
  return /merged/i.test(pull.state ?? "");
}

export function isOpenPull(pull: OverviewRepo["pullRequests"][number] | OverviewSummary["pullRequests"][number]): boolean {
  return !isMerged(pull) && !/closed/i.test(pull.state ?? "");
}

function isFailing(pull: OverviewRepo["pullRequests"][number]): boolean {
  return /fail|error|cancel/i.test([pull.ci, pull.deploy].filter(Boolean).join(" "));
}

function pullLabel(pull: OverviewRepo["pullRequests"][number], repo: OverviewRepo): string {
  if (pull.number && pull.title?.trim()) return `#${pull.number} ${pull.title.trim()}`;
  if (pull.number) return `#${pull.number}`;
  if (pull.title?.trim()) return pull.title.trim();
  return pull.branch?.trim() || repo.displayName;
}

function attentionItems(
  repos: OverviewRepo[],
  waiting: SessionOverviewModel["waiting"],
  stalled: SessionOverviewModel["stalled"],
  questions: SessionOverviewModel["questions"],
): OverviewAttentionItem[] {
  const failing: OverviewAttentionItem[] = repos.flatMap((repo) =>
    repo.pullRequests.filter(isFailing).map((pull) => ({
      kind: "failing",
      label: pullLabel(pull, repo),
      detail: `Checks failed in ${repo.displayName}`,
      href: pull.url,
    })),
  );
  const review: OverviewAttentionItem[] = repos.flatMap((repo) =>
    repo.pullRequests
      .filter((pull) => isOpenPull(pull) && !isFailing(pull))
      .map((pull) => ({
        kind: "review" as const,
        label: pullLabel(pull, repo),
        detail: `Review or merge is pending in ${repo.displayName}`,
        href: pull.url,
      })),
  );
  const openQuestions: OverviewAttentionItem[] = questions
    .map((question, index) => ({ question, index }))
    .filter(({ question }) => !question.answer?.trim())
    .map(({ question, index }) => ({
      kind: "question",
      label: question.question,
      detail: "Answer is still needed",
      href: `#question-${index + 1}`,
    }));
  const blocked: OverviewAttentionItem[] = [
    ...stalled.map((item, index) => ({
      kind: "stalled" as const,
      label: item.label,
      detail: item.reason,
      href: `#stalled-${index + 1}`,
    })),
    ...waiting.map((item, index) => ({
      kind: "stalled" as const,
      label: item.label,
      detail: item.reason,
      href: `#waiting-${index + 1}`,
    })),
  ];
  return [...failing, ...review, ...openQuestions, ...blocked]
    .slice(0, 3)
    .map((item) => ({ ...item, label: item.label.trim(), detail: item.detail.trim() }));
}

function pullStateRank(pull: OverviewSummary["pullRequests"][number]): number {
  if (isOpenPull(pull)) return 0;
  if (isMerged(pull)) return 1;
  return 2;
}

function buildSummary(
  status: string,
  repos: OverviewRepo[],
  skills: SessionOverviewModel["skills"],
  stalled: SessionOverviewModel["stalled"],
  waiting: SessionOverviewModel["waiting"],
  questions: SessionOverviewModel["questions"],
  timeline: SessionOverviewModel["timeline"],
  usage: OverviewUsage,
): OverviewSummary {
  const pulls = repos.flatMap((repo) => repo.pullRequests);
  const merged = pulls.filter(isMerged).length;
  const open = pulls.filter(isOpenPull).length;
  const failing = pulls.filter(isFailing).length;
  const openQuestions = questions.filter((question) => !question.answer?.trim()).length;
  const commits = repos.reduce((total, repo) => total + repo.commits.length, 0);
  const directCommits = repos.reduce((total, repo) => total + repo.directCommits.length, 0);
  const headlineParts = [
    `${merged} PR${merged === 1 ? "" : "s"} merged`,
    ...(open > 0 ? [`${open} open`] : []),
    ...(failing > 0 ? [`${failing} failing`] : []),
    ...(openQuestions > 0 ? [`${openQuestions} question${openQuestions === 1 ? "" : "s"} open`] : []),
  ];
  const state = status.trim() ? `${status.trim()[0]?.toUpperCase()}${status.trim().slice(1)}` : "Status unknown";
  const stoppedCount = stalled.length + waiting.length;
  return {
    headline: `${state}: ${headlineParts.join(", ")}${headlineParts.length === 1 && commits > 0 ? `, ${commits} commit${commits === 1 ? "" : "s"} to the default branch` : ""}`,
    stats: [
      { label: "Status", value: status || "unknown" },
      { label: "Total cost", value: compactMoney(usage.usd) },
      { label: "Tokens", value: compactNumber(usage.tokens) },
      { label: "Repos touched", value: String(repos.length) },
      { label: "Default-branch commits", value: String(commits) },
      { label: "Direct commits", value: String(directCommits) },
      { label: "PRs", value: `${merged} merged / ${open} open / ${failing} failing` },
      { label: "Skills used", value: String(new Set(skills.map((skill) => skill.name)).size) },
      { label: "Open questions", value: String(openQuestions) },
    ],
    attention: attentionItems(repos, waiting, stalled, questions),
    pullRequests: repos
      .flatMap((repo) => repo.pullRequests.map((pull) => ({ ...pull, repo: repo.name, displayRepo: repo.displayName })))
      .sort((left, right) => pullStateRank(left) - pullStateRank(right) || left.displayRepo.localeCompare(right.displayRepo) || (left.number ?? 0) - (right.number ?? 0)),
    directCommits: repos.flatMap((repo) => repo.directCommits.flatMap((commit) => commit.url ? [{ ...commit, repo: repo.name, displayRepo: repo.displayName, url: commit.url }] : [])),
    sections: [
      { id: "repos", label: "Repos", count: repos.length, href: "#repos" },
      { id: "skills", label: "Skills", count: skills.length, href: "#skills" },
      { id: "stalled", label: "Stalled", count: stoppedCount, href: "#stalled" },
      { id: "timeline", label: "Timeline", count: timeline.length, href: "#timeline" },
      { id: "questions", label: "Q&A", count: openQuestions, href: "#questions" },
    ],
  };
}

export function buildSessionOverview(facts: OverviewFactsInput): SessionOverviewModel {
  if (facts.schemaVersion !== 1) {
    throw new Error(`Unsupported overview schema version: ${String(facts.schemaVersion)}`);
  }
  if (!facts.id.trim() || !facts.title.trim()) {
    throw new Error("Overview id and title are required.");
  }

  const repos = (facts.repos ?? [])
    .map((repo) => ({
      ...repo,
      displayName: displayName(repo),
      remote: repo.remote ?? null,
      url: repo.url ?? (repo.remote ? null : githubBase(repo)),
      path: repo.path ?? null,
      defaultBranch: repo.defaultBranch ?? null,
      usage: buildUsage(repo.usage),
      commits: [...(repo.commits ?? [])].sort((left, right) => (right.at ?? "").localeCompare(left.at ?? "")),
      directCommits: [...(repo.directCommits ?? [])],
      pullRequests: [...(repo.pullRequests ?? [])],
    }))
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
  const skillsByName = new Map<string, number>();
  for (const skill of facts.skills ?? []) {
    const name = skill.name.trim();
    if (name === "") continue;
    skillsByName.set(name, (skillsByName.get(name) ?? 0) + Math.max(1, Math.trunc(skill.loads ?? 1)));
  }
  const skills = [...skillsByName].map(([name, loads]) => ({ name, loads }))
    .sort((left, right) => right.loads - left.loads || left.name.localeCompare(right.name));
  const usage = buildUsage(
    facts.usage ?? {
      usd: sumKnown(repos.map((repo) => repo.usage.usd)),
      tokens: sumKnown(repos.map((repo) => repo.usage.tokens)),
      models: repos.flatMap((repo) =>
        repo.usage.models.map((model) => ({
          name: model.name,
          usd: model.usd,
          tokens: model.tokens,
        })),
      ),
    },
  );

  const stalled = [...(facts.stalled ?? [])].map((item) => ({ ...item, since: item.since ?? null }));
  const waiting = [...(facts.waiting ?? [])];
  const timeline = [...(facts.timeline ?? [])].sort((left, right) => left.at.localeCompare(right.at));
  const questions = [...(facts.questions ?? [])];

  return {
    id: facts.id,
    title: facts.title,
    description: facts.description ?? null,
    status: facts.status,
    startedAt: facts.startedAt ?? null,
    finishedAt: facts.finishedAt ?? null,
    generatedAt: facts.generatedAt ?? new Date().toISOString(),
    build: facts.build?.sha ? { sha: facts.build.sha, deployedAt: facts.build.deployedAt ?? null } : null,
    totals: {
      repos: repos.length,
      commits: repos.reduce((total, repo) => total + repo.commits.length, 0),
      directCommits: repos.reduce((total, repo) => total + repo.directCommits.length, 0),
      pullRequests: repos.reduce((total, repo) => total + repo.pullRequests.length, 0),
      usage,
    },
    summary: buildSummary(facts.status, repos, skills, stalled, waiting, questions, timeline, usage),
    repos,
    skills,
    stalled,
    waiting,
    timeline,
    questions,
  };
}
