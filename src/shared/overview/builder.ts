import type {
  OverviewFactsInput,
  OverviewModelInput,
  OverviewModelUsage,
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

function displayName(name: string): string {
  return name.split("/").filter(Boolean).slice(-2).join("/") || name;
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
      displayName: displayName(repo.name),
      path: repo.path ?? null,
      defaultBranch: repo.defaultBranch ?? null,
      usage: buildUsage(repo.usage),
      commits: [...(repo.commits ?? [])].sort((left, right) => (right.at ?? "").localeCompare(left.at ?? "")),
      pullRequests: [...(repo.pullRequests ?? [])],
    }))
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
  const skills = (facts.skills ?? [])
    .filter((skill) => skill.name.trim() !== "")
    .map((skill) => ({ name: skill.name, loads: Math.max(1, Math.trunc(skill.loads ?? 1)) }))
    .sort((left, right) => right.loads - left.loads || left.name.localeCompare(right.name));
  const usage = buildUsage(facts.usage ?? {
    usd: sumKnown(repos.map((repo) => repo.usage.usd)),
    tokens: sumKnown(repos.map((repo) => repo.usage.tokens)),
    models: repos.flatMap((repo) => repo.usage.models.map((model) => ({
      name: model.name,
      usd: model.usd,
      tokens: model.tokens,
    }))),
  });

  return {
    id: facts.id,
    title: facts.title,
    description: facts.description ?? null,
    status: facts.status,
    startedAt: facts.startedAt ?? null,
    finishedAt: facts.finishedAt ?? null,
    generatedAt: facts.generatedAt ?? new Date().toISOString(),
    totals: {
      repos: repos.length,
      commits: repos.reduce((total, repo) => total + repo.commits.length, 0),
      pullRequests: repos.reduce((total, repo) => total + repo.pullRequests.length, 0),
      usage,
    },
    repos,
    skills,
    stalled: [...(facts.stalled ?? [])].map((item) => ({ ...item, since: item.since ?? null })),
    waiting: [...(facts.waiting ?? [])],
    timeline: [...(facts.timeline ?? [])].sort((left, right) => left.at.localeCompare(right.at)),
    questions: [...(facts.questions ?? [])],
  };
}
