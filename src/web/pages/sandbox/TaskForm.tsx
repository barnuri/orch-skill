import { useEffect, useState } from "react";
import { TASK_BODY_MAX, TASK_TITLE_MAX } from "../../../shared/dto/sandbox";
import { queryClient } from "../../api/queries";
import { describeFailure } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button, Chip, EmptyState, Segmented, Select } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { defaultPrivacy, useSandboxRepos, type Privacy } from "./use-sandbox-repos";
import { TASKS_KEY } from "./use-sandbox-tasks";
import { hostQueryKey } from "../../api/hosts";

/** The new-task form: repo from the allow-list, title, description and the privacy default with its reason. */
export function TaskForm({ onCreated }: { readonly onCreated: (id: string) => void }) {
  const repos = useSandboxRepos();
  const push = useToast();
  const [repo, setRepo] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [privacy, setPrivacy] = useState<Privacy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const first = repos.repos[0];
    if (repo === "" && first !== undefined) setRepo(first.full_name);
  }, [repo, repos.repos]);

  if (repos.state === "loading") return <PageLoader label="Loading repositories…" onRetry={repos.refetch} />;
  if (repos.state === "error") {
    return (
      <div className="page-error" role="alert">
        <h2>Repositories failed to load</h2>
        <p className="muted">{repos.message}</p>
        <Button onClick={repos.refetch}>Retry</Button>
      </div>
    );
  }
  if (repos.state === "empty") {
    return <EmptyState title="No repositories allowed yet" action={<a className="button primary" href="#/sandbox/repos">Open Repos</a>}>{repos.message}</EmptyState>;
  }
  const selected = repos.repos.find((item) => item.full_name === repo) ?? repos.repos[0];
  if (selected === undefined) return null;
  const fallback = defaultPrivacy(selected);
  const chosen = privacy ?? fallback.value;
  const lockedPrivate = selected.visibility === "private";
  const valid = title.trim() !== "" && title.length <= TASK_TITLE_MAX && body.length <= TASK_BODY_MAX;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError("");
    const result = await sandboxApi.createTask({ repo: selected.full_name, title: title.trim(), body, privacy: chosen });
    setBusy(false);
    if (result.kind !== "ok") {
      setError(describeFailure(result, "Could not create the task"));
      return;
    }
    push("ok", `Task created for ${selected.full_name}`);
    setTitle("");
    setBody("");
    setPrivacy(null);
    await queryClient.invalidateQueries({ queryKey: [`${hostQueryKey()}:${TASKS_KEY}`] });
    onCreated(result.body.id);
  };

  return (
    <form className="sandbox-form" aria-label="New task" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <h2>New task</h2>
      <label className="sandbox-field"><span>Repository</span>
        <Select value={selected.full_name} aria-label="Repository" options={repos.repos.map((item) => ({ value: item.full_name, label: item.full_name }))} onChange={(next) => { setRepo(next); setPrivacy(null); }} />
      </label>
      <label className="sandbox-field"><span>Title</span>
        <input className="sandbox-input" value={title} maxLength={TASK_TITLE_MAX} onChange={(event) => setTitle(event.target.value)} placeholder="What should the agent do?" />
      </label>
      <label className="sandbox-field"><span>Description</span>
        <textarea className="sandbox-input" rows={5} value={body} maxLength={TASK_BODY_MAX} onChange={(event) => setBody(event.target.value)} placeholder="Context, files, acceptance checks" />
      </label>
      <div className="sandbox-field"><span>Privacy</span>
        <Segmented label="Privacy" value={chosen} options={lockedPrivate ? [{ value: "no-train", label: "No-train" }] : [{ value: "any", label: "Any model" }, { value: "no-train", label: "No-train" }]} onChange={(next) => setPrivacy(next as Privacy)} />
        <p className="sandbox-hint"><Chip status={chosen === "no-train" ? "done" : "waiting"}>{chosen === "no-train" ? "no-train" : "may-train"}</Chip> {chosen === fallback.value ? fallback.reason : "Changed from the default for this task."}</p>
      </div>
      {error === "" ? null : <p className="sandbox-error" role="alert">{error}</p>}
      <Button variant="primary" type="submit" disabled={!valid || busy}>{busy ? "Creating…" : "Create task"}</Button>
    </form>
  );
}
