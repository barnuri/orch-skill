import { Checkbox } from "../../components/Checkbox";
import { Button, Chip, EmptyState } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import type { SandboxRepoAccess } from "../../../shared/dto/sandbox";
import type { DispatcherReport } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";
import { useRepoAccess } from "./use-repo-access";

const SOURCE_LABEL = { configured: "set by Helm", added: "added here", token: "token scope" } as const;

function RepoRow({ repo, pending, onChange }: { readonly repo: SandboxRepoAccess; readonly pending: boolean; readonly onChange: (allowed: boolean) => void }) {
  const detail = repo.policy_source === "override" ? "policy override" : repo.visibility === "unknown" ? "visibility unknown" : `${repo.visibility} repository`;
  return (
    <li className="sbx-repo-row" data-repo={repo.full_name}>
      <div className="sbx-repo-main">
        <strong>{repo.full_name}</strong>
        <small>{detail}{repo.allowed && repo.source !== null ? ` · ${SOURCE_LABEL[repo.source]}` : ""}</small>
        {repo.policy_warning ? <small className="sbx-repo-warning" role="note" data-testid="policy-warning">{repo.policy_warning}</small> : null}
      </div>
      <div className="sbx-repo-chips">
        <Chip status={repo.privacy === "no-train" ? "done" : "skipped"}>{repo.privacy === "no-train" ? "no-train" : "may-train"}</Chip>
        <Chip status={repo.allowed ? "done" : "skipped"}>{repo.allowed ? "Allowed" : "Not allowed"}</Chip>
      </div>
      <Button disabled={pending} onClick={() => onChange(!repo.allowed)} aria-label={`${repo.allowed ? "Remove" : "Allow"} ${repo.full_name}`}>
        {pending ? "Saving…" : repo.allowed ? "Remove" : "Allow"}
      </Button>
    </li>
  );
}

/** Every repository the sandbox token reaches. The owner allows or removes one for tasks and chats, and the change is kept on the dispatcher. */
export function ReposCard({ github }: { readonly github: DispatcherReport["github"] }) {
  const repos = useRepoAccess();
  let body;
  if (repos.state === "loading") body = <PageLoader label="Loading repositories…" onRetry={repos.refetch} />;
  else if (repos.state === "error") {
    body = (
      <div className="page-error" role="alert">
        <h2>Repositories failed to load</h2>
        <p className="muted">{repos.message}</p>
        <Button onClick={repos.refetch}>Retry</Button>
      </div>
    );
  } else if (repos.repos.length === 0) {
    body = <EmptyState title="No repositories">{repos.search !== "" || repos.allowedOnly ? "Nothing matches the filter." : "The token reaches no repository."}</EmptyState>;
  } else {
    body = (
      <ul className="sbx-rows sbx-repo-list" aria-label="Repositories">
        {repos.repos.map((repo) => <RepoRow key={repo.full_name} repo={repo} pending={repos.pending === repo.full_name} onChange={(allowed) => repos.setAllowed(repo.full_name, allowed)} />)}
      </ul>
    );
  }
  const mayTrain = repos.state === "ready" ? repos.repos.filter((repo) => repo.allowed && repo.privacy === "any").map((repo) => repo.full_name) : [];
  return (
    <SetupCard
      title="Repositories"
      wide
      hint="Every repository the token reaches. Only allowed ones accept tasks and chats. Pull requests open as the token account."
      aside={repos.state === "ready" ? <Chip status="skipped">{`${repos.total} found`}</Chip> : undefined}
    >
      <div className="sbx-repo-tools">
        <input className="sbx-repo-search" type="search" aria-label="Search repositories" placeholder="Search owner/name" value={repos.search} onChange={(event) => repos.setSearch(event.target.value)} />
        <span className="sbx-repo-only"><Checkbox label="Allowed only" checked={repos.allowedOnly} onChange={repos.setAllowedOnly} /></span>
      </div>
      {repos.state === "ready" ? (
        <p className="sbx-line" data-testid="may-train-repos">
          <span className="sbx-key">May-train repos (allowed, loaded)</span> {mayTrain.length === 0 ? "None: every allowed repo is no-train." : mayTrain.join(", ")}
        </p>
      ) : null}
      {repos.changeError === "" ? null : <p className="sbx-line" role="alert">{repos.changeError}</p>}
      {body}
      {repos.hasMore ? <Button disabled={repos.loadingMore} onClick={repos.loadMore}>{repos.loadingMore ? "Loading…" : "Load more"}</Button> : null}
      {github === null || github.account === "" ? null : <p className="sbx-line"><span className="sbx-key">GitHub account</span> {github.account}</p>}
    </SetupCard>
  );
}
