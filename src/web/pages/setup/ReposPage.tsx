import { useMemo, useState } from "react";
import { Button, Checkbox, Chip, EmptyState, SearchField, Select, SelectionBar, Segmented } from "../../components";
import { persistRepoPolicy, readRepoPolicy } from "./setup-state";
import { SetupLayout } from "./SetupLayout";

interface RepoRow { readonly id: number; readonly name: string; readonly visibility: "private" | "public"; readonly branch: string; readonly ruleset: "active" | "missing" | "unavailable"; readonly pushed: string; readonly pushedAt: string; readonly policy: "no-train" | "all models" }

const REPOS: readonly RepoRow[] = [
  { id: 1, name: "barnuri/orch-skill", visibility: "public", branch: "master", ruleset: "active", pushed: "4 min ago", pushedAt: "2026-12-10T17:23:00Z", policy: "all models" },
  { id: 2, name: "barnuri/agent-sandbox", visibility: "private", branch: "master", ruleset: "missing", pushed: "12 min ago", pushedAt: "2026-12-10T17:15:00Z", policy: "no-train" },
  { id: 3, name: "barnuri/llm-hub", visibility: "public", branch: "master", ruleset: "active", pushed: "28 min ago", pushedAt: "2026-12-10T16:59:00Z", policy: "all models" },
  { id: 4, name: "barnuri/personal-notes", visibility: "private", branch: "main", ruleset: "unavailable", pushed: "3 days ago", pushedAt: "2026-12-07T12:00:00Z", policy: "no-train" },
];

type SortKey = "name" | "visibility" | "branch" | "ruleset" | "pushed" | "policy";

/** A saved override applies only when the repo allows it: private repos never move to "all models". */
function savedPolicy(repo: RepoRow): RepoRow["policy"] {
  const saved = readRepoPolicy(repo.name);
  return saved === undefined || (repo.visibility === "private" && saved === "all models") ? repo.policy : saved;
}

export function ReposPage() {
  const [selected, setSelected] = useState<Set<number>>(new Set([1, 2, 3]));
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [direction, setDirection] = useState<"asc" | "desc">("asc");
  const [applyMode, setApplyMode] = useState("open-github");
  const [policies, setPolicies] = useState<Record<number, RepoRow["policy"]>>(() => Object.fromEntries(REPOS.map((repo) => [repo.id, savedPolicy(repo)])));
  const choosePolicy = (repo: RepoRow, next: RepoRow["policy"]): void => {
    if (repo.visibility === "private" && next === "all models") {
      return;
    }
    setPolicies((current) => ({ ...current, [repo.id]: next }));
    persistRepoPolicy(repo.name, next);
  };
  const rows = useMemo(() => REPOS.filter((repo) => [repo.name, repo.visibility, repo.branch, repo.ruleset, repo.pushed, repo.policy].some((value) => value.toLowerCase().includes(query.toLowerCase()))).sort((a, b) => {
    const result = sort === "pushed"
      ? Date.parse(a.pushedAt) - Date.parse(b.pushedAt)
      : String(a[sort]).localeCompare(String(b[sort]));
    return result * (direction === "asc" ? 1 : -1);
  }), [query, sort, direction]);
  const chooseAll = (checked: boolean): void => setSelected(checked ? new Set(rows.map((repo) => repo.id)) : new Set());
  const sortBy = (column: SortKey): void => { setDirection(sort === column && direction === "asc" ? "desc" : "asc"); setSort(column); };
  return (
    <SetupLayout screen="repos" title="Repos" demoData subtitle="Pick installed repositories, then check protection and the default privacy route.">
      <div className="setup-repo-tools"><SearchField label="Filter repositories" value={query} onChange={setQuery} placeholder="Filter every column" /><Segmented label="Sort direction" value={direction} options={[{ value: "asc", label: "Ascending" }, { value: "desc", label: "Descending" }]} onChange={(value) => setDirection(value as "asc" | "desc")} /></div>
      <div className="setup-repo-table" role="table" aria-label="GitHub repositories">
        <div className="setup-repo-head" role="row"><Checkbox checked={rows.length > 0 && rows.every((repo) => selected.has(repo.id))} onChange={chooseAll} aria-label="Select all filtered repositories" />{([['name', 'Repository'], ['visibility', 'Visibility'], ['branch', 'Branch'], ['ruleset', 'Ruleset'], ['policy', 'Privacy'], ['pushed', 'Last push']] as const).map(([key, label]) => <button type="button" role="columnheader" aria-sort={sort === key ? (direction === "asc" ? "ascending" : "descending") : "none"} onClick={() => sortBy(key)} key={key}>{label}{sort === key ? (direction === "asc" ? " ↑" : " ↓") : ""}</button>)}</div>
        {rows.length === 0 ? <EmptyState title="No repositories match">Widen the filter to show repositories from this installation.</EmptyState> : rows.map((repo) => (
          <div className="setup-repo-row" role="row" key={repo.id}>
            <Checkbox checked={selected.has(repo.id)} onChange={(checked) => setSelected((current) => { const next = new Set(current); checked ? next.add(repo.id) : next.delete(repo.id); return next; })} aria-label={`Select ${repo.name}`} />
            <strong role="cell">{repo.name}</strong><span role="cell"><Chip status={repo.visibility === "private" ? "default" : "done"}>{repo.visibility}</Chip></span><span role="cell" className="mono">{repo.branch}</span><span role="cell"><Chip status={repo.ruleset === "active" ? "done" : repo.ruleset === "missing" ? "waiting" : "default"}>{repo.ruleset}</Chip></span><span role="cell"><Select value={policies[repo.id] ?? repo.policy} aria-label={`Privacy for ${repo.name}`} options={repo.visibility === "private" ? [{ value: "no-train", label: "No-train" }, { value: "all models", label: "All models · warning", disabled: true }] : [{ value: "all models", label: "All models" }, { value: "no-train", label: "No-train · stricter" }]} onChange={(next) => choosePolicy(repo, next as RepoRow["policy"])} /></span><span role="cell" className="muted">{repo.pushed}</span>
          </div>
        ))}
      </div>
      {selected.size === 0 ? null : <SelectionBar summary={`${selected.size} repos selected`} detail={`${[...selected].filter((id) => REPOS.find((repo) => repo.id === id)?.ruleset !== "active").length} without an active ruleset`} actions={<><Select value={applyMode} aria-label="Ruleset action" options={[{ value: "open-github", label: "Open GitHub rulesets" }, { value: "apply-token", label: "Apply with one-time token" }, { value: "copy-command", label: "Copy ghx command" }]} onChange={setApplyMode} /><Button variant="primary">Apply options</Button></>} />}
    </SetupLayout>
  );
}
