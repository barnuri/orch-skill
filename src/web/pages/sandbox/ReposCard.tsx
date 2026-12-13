import { Button, Chip, EmptyState } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import type { DispatcherReport } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";
import { defaultPrivacy, useSandboxRepos } from "./use-sandbox-repos";

/** The dispatcher allow-list: the only repositories tasks and chats may use, each with its privacy default and the reason. */
export function ReposCard({ github }: { readonly github: DispatcherReport["github"] }) {
  const repos = useSandboxRepos();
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
  } else if (repos.state === "empty") body = <EmptyState title="No repositories allowed">{repos.message}</EmptyState>;
  else {
    body = (
      <ul className="sbx-rows" aria-label="Allowed repositories">
        {repos.repos.map((repo) => {
          const policy = defaultPrivacy(repo);
          return (
            <li key={repo.full_name}>
              <div><strong>{repo.full_name}</strong><small>{policy.reason}</small></div>
              <Chip status={policy.value === "no-train" ? "done" : "skipped"}>{policy.value === "no-train" ? "no-train" : "any model"}</Chip>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <SetupCard title="Repositories" hint="Only these repositories accept tasks and chats. Pull requests open as the token account.">
      {body}
      {github === null || github.account === "" ? null : <p className="sbx-line"><span className="sbx-key">GitHub account</span> {github.account}</p>}
    </SetupCard>
  );
}
