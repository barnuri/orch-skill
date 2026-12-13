import { Chip } from "../../components";
import { SetupCard } from "./SetupCard";
import { useSandboxRepos } from "./use-sandbox-repos";

/** no-train versus may-train per repository, from the dispatcher allow-list. */
export function ModelPolicyCard() {
  const repos = useSandboxRepos();
  const strict = repos.repos.filter((repo) => repo.privacy === "no-train");
  const open = repos.repos.filter((repo) => repo.privacy !== "no-train");
  return (
    <SetupCard title="Model policy" hint="A no-train repository uses only models that do not train on prompts. Other repositories may use any model.">
      {repos.state !== "ready" ? <p className="sbx-muted">{repos.state === "loading" ? "Loading…" : repos.message === "" ? "The policy list is unavailable." : repos.message}</p> : (
        <ul className="sbx-rows" aria-label="Model policy per repository">
          <li><div><strong>no-train</strong><small>{strict.length === 0 ? "No repository" : strict.map((repo) => repo.full_name).join(", ")}</small></div><Chip status="done">{String(strict.length)}</Chip></li>
          <li><div><strong>may-train</strong><small>{open.length === 0 ? "No repository" : open.map((repo) => repo.full_name).join(", ")}</small></div><Chip status="skipped">{String(open.length)}</Chip></li>
        </ul>
      )}
      <p className="sbx-line sbx-muted">Override per repository with <code>DISPATCHER_REPOSITORY_POLICY_OVERRIDES</code> on the dispatcher.</p>
    </SetupCard>
  );
}
