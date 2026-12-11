import { useEffect, useMemo, useState } from "react";
import { api } from "../../api/client";
import { invalidateGitHubRepositories, useGitHubApp, useGitHubInstallations, useGitHubRepositories } from "../../api/queries";
import { Button, Checkbox, Chip, EmptyState, SearchField, Select, SelectionBar, Segmented } from "../../components";
import { useToast } from "../../components/Toast";
import type { GitHubRepository, GitHubRulesetPlanResult } from "../../../shared/types/github";
import { SandboxGate } from "./SandboxGate";
import { persistRepoPolicy, readRepoPolicy } from "./sandbox-state";
import { SandboxLayout } from "./SandboxLayout";

type PrivacyPolicy = "no-train" | "all models";
type SortKey = "full_name" | "visibility" | "default_branch" | "ruleset" | "updated_at" | "policy";

interface RepoRow extends GitHubRepository {
  readonly policy: PrivacyPolicy;
}

function defaultPolicy(repo: GitHubRepository): PrivacyPolicy {
  const saved = readRepoPolicy(repo.full_name);
  if (repo.visibility === "private") {
    return "no-train";
  }
  return saved ?? "all models";
}

function lastPush(value: string | null): string {
  if (value === null) {
    return "not reported";
  }
  return new Intl.DateTimeFormat([], { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function repoSortValue(repo: RepoRow, sort: SortKey): string | number {
  if (sort === "updated_at") {
    return repo.updated_at === null ? 0 : Date.parse(repo.updated_at);
  }
  return repo[sort];
}

export function ReposPage() {
  const app = useGitHubApp();
  const installations = useGitHubInstallations(app.data?.has_user_token === true);
  const [installationId, setInstallationId] = useState<number | null>(null);
  const repositories = useGitHubRepositories(installationId);
  const push = useToast();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("full_name");
  const [direction, setDirection] = useState<"asc" | "desc">("asc");
  const [policies, setPolicies] = useState<Record<number, PrivacyPolicy>>({});
  const [busy, setBusy] = useState(false);
  const [plans, setPlans] = useState<GitHubRulesetPlanResult[]>([]);

  useEffect(() => {
    if (installationId === null && installations.data?.items[0] !== undefined) {
      setInstallationId(installations.data.items[0].id);
    }
  }, [installationId, installations.data]);

  useEffect(() => {
    const repos = repositories.data?.available ?? [];
    setSelected(new Set(repos.filter((repo) => repo.selected).map((repo) => repo.id)));
    setPolicies(Object.fromEntries(repos.map((repo) => [repo.id, defaultPolicy(repo)])));
  }, [repositories.data]);

  const rows = useMemo<RepoRow[]>(() => {
    const values = (repositories.data?.available ?? []).map((repo) => ({ ...repo, policy: policies[repo.id] ?? defaultPolicy(repo) }));
    const needle = query.toLowerCase();
    return values.filter((repo) => [repo.full_name, repo.visibility, repo.default_branch, repo.ruleset, lastPush(repo.updated_at), repo.policy].some((value) => value.toLowerCase().includes(needle))).sort((a, b) => {
      const first = repoSortValue(a, sort);
      const second = repoSortValue(b, sort);
      const result = typeof first === "number" && typeof second === "number" ? first - second : String(first).localeCompare(String(second));
      return result * (direction === "asc" ? 1 : -1);
    });
  }, [repositories.data, query, sort, direction, policies]);

  const choosePolicy = (repo: RepoRow, next: PrivacyPolicy): void => {
    if (repo.visibility === "private" && next === "all models") {
      return;
    }
    setPolicies((current) => ({ ...current, [repo.id]: next }));
    persistRepoPolicy(repo.full_name, next);
  };

  const changeSelection = async (repo: RepoRow, checked: boolean): Promise<void> => {
    if (installationId === null) {
      return;
    }
    setBusy(true);
    const result = await api.changeGitHubRepository(installationId, repo.id, checked);
    setBusy(false);
    if (result.kind !== "ok") {
      push("error", `Could not ${checked ? "add" : "remove"} ${repo.full_name}`);
      return;
    }
    await invalidateGitHubRepositories();
    push("ok", `${repo.full_name} ${checked ? "added" : "removed"}`);
  };

  const chooseAll = async (checked: boolean): Promise<void> => {
    await Promise.all(rows.filter((repo) => selected.has(repo.id) !== checked).map((repo) => changeSelection(repo, checked)));
  };

  const sortBy = (column: SortKey): void => {
    setDirection(sort === column && direction === "asc" ? "desc" : "asc");
    setSort(column);
  };

  const generatePlans = async (): Promise<void> => {
    const targets = rows.filter((repo) => selected.has(repo.id) && repo.ruleset !== "active");
    if (targets.length === 0) {
      push("ok", "Every selected repository already has an active ruleset");
      return;
    }
    setBusy(true);
    const results = await Promise.all(targets.map(async (repo) => api.getGitHubRulesetPlan({ owner: repo.full_name.split("/")[0] ?? "", repo: repo.name, default_branch: repo.default_branch })));
    setBusy(false);
    const failed = results.find((result) => result.kind !== "ok");
    if (failed !== undefined) {
      push("error", "Could not create every ruleset plan");
      return;
    }
    setPlans(results.flatMap((result) => result.kind === "ok" ? [result.body] : []));
    push("ok", `${targets.length} ruleset ${targets.length === 1 ? "plan" : "plans"} generated. The App cannot apply them.`);
  };

  const copyPlan = async (): Promise<void> => {
    if (plans.length === 0) {
      return;
    }
    await navigator.clipboard.writeText(plans.flatMap((plan) => plan.commands.map((command) => command.command)).join("\n"));
    push("ok", "Ruleset commands copied");
  };

  const loading = app.isPending || (app.data?.has_user_token === true && (installations.isPending || repositories.isPending));
  const error = app.error ?? installations.error ?? repositories.error;
  const state = loading ? "loading" : error !== null ? "error" : app.data?.configured !== true ? "ready" : app.data.has_user_token === false ? "ready" : installations.data?.items.length === 0 ? "empty" : "ready";
  const installationsOptions = (installations.data?.items ?? []).map((item) => ({ value: String(item.id), label: item.account }));

  return (
    <SandboxLayout screen="repos" title="Repos" subtitle="Select installed repositories, then check protection and the default privacy route.">
      <SandboxGate state={state} label="GitHub repositories" message={error instanceof Error ? error.message : undefined} onRetry={() => { void app.refetch(); void installations.refetch(); void repositories.refetch(); }}>
        {app.data?.configured !== true ? <EmptyState title="Create a GitHub App first" action={<a className="button primary" href="#/sandbox/github">Open GitHub</a>}>The repository connector is available after the App credentials exist on the server.</EmptyState> : null}
        {app.data?.configured === true && app.data.has_user_token === false ? <EmptyState title="Authorize the GitHub user first" action={<a className="button primary" href="#/sandbox/github">Open GitHub</a>}>The server needs a user token before it can list installations and repositories.</EmptyState> : null}
        {state === "ready" ? <>
          <div className="sandbox-repo-tools"><Select value={installationId === null ? "" : String(installationId)} aria-label="GitHub installation" options={installationsOptions} onChange={(value) => { setInstallationId(Number(value)); setPlans([]); }} /><SearchField label="Filter repositories" value={query} onChange={setQuery} placeholder="Filter every column" /><Segmented label="Sort direction" value={direction} options={[{ value: "asc", label: "Ascending" }, { value: "desc", label: "Descending" }]} onChange={(value) => setDirection(value as "asc" | "desc")} /></div>
          <div className="sandbox-repo-table" role="table" aria-label="GitHub repositories">
            <div className="sandbox-repo-head" role="row"><Checkbox checked={rows.length > 0 && rows.every((repo) => selected.has(repo.id))} onChange={(checked) => { void chooseAll(checked); }} aria-label="Select all filtered repositories" />{([["full_name", "Repository"], ["visibility", "Visibility"], ["default_branch", "Branch"], ["ruleset", "Ruleset"], ["policy", "Privacy"], ["updated_at", "Last push"]] as const).map(([key, label]) => <button type="button" role="columnheader" aria-sort={sort === key ? (direction === "asc" ? "ascending" : "descending") : "none"} onClick={() => sortBy(key)} key={key}>{label}{sort === key ? (direction === "asc" ? " ↑" : " ↓") : ""}</button>)}</div>
            {rows.length === 0 ? <EmptyState title="No repositories match">Widen the filter to show repositories from this installation.</EmptyState> : rows.map((repo) => (
              <div className="sandbox-repo-row" role="row" key={repo.id}>
                <Checkbox checked={selected.has(repo.id)} onChange={(checked) => { void changeSelection(repo, checked); }} disabled={busy} aria-label={`Select ${repo.full_name}`} />
                <strong role="cell">{repo.full_name}</strong><span role="cell"><Chip status={repo.visibility === "private" ? "default" : "done"}>{repo.visibility}</Chip></span><span role="cell" className="mono">{repo.default_branch}</span><span role="cell"><Chip status={repo.ruleset === "active" ? "done" : repo.ruleset === "missing" ? "waiting" : "default"}>{repo.ruleset}</Chip></span><span role="cell"><Select value={repo.policy} aria-label={`Privacy for ${repo.full_name}`} options={repo.visibility === "private" ? [{ value: "no-train", label: "No-train" }, { value: "all models", label: "All models · warning", disabled: true }] : [{ value: "all models", label: "All models" }, { value: "no-train", label: "No-train · stricter" }]} onChange={(next) => choosePolicy(repo, next as PrivacyPolicy)} /></span><span role="cell" className="muted">{lastPush(repo.updated_at)}</span>
              </div>
            ))}
          </div>
          {selected.size === 0 ? null : <SelectionBar summary={`${selected.size} repos selected`} detail={`${rows.filter((repo) => selected.has(repo.id) && repo.ruleset !== "active").length} without an active ruleset`} actions={<Button variant="primary" disabled={busy} onClick={() => { void generatePlans(); }}>Generate ruleset plans</Button>} />}
          {plans.length === 0 ? null : <div className="sandbox-inline-warning" role="status"><strong>The GitHub App cannot apply repository rules.</strong>{plans.map((plan) => <section key={`${plan.owner}/${plan.repo}`}><p>{plan.owner}/{plan.repo}</p><pre>{plan.commands.map((command) => command.command).join("\n")}</pre></section>)}<Button onClick={() => { void copyPlan(); }}>Copy ghx commands</Button></div>}
        </> : null}
        {state === "empty" && app.data?.configured === true && app.data.has_user_token === true ? <EmptyState title="No GitHub installations found">Install the App for an account or organization, then refresh this page.</EmptyState> : null}
      </SandboxGate>
    </SandboxLayout>
  );
}
