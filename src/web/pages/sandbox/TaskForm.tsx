import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { MatrixOptions } from "../../../shared/dto/sandbox";
import { TASK_BODY_MAX, TASK_GROUP_REPOS_MAX, TASK_TITLE_MAX } from "../../../shared/dto/sandbox";
import { queryClient } from "../../api/queries";
import { describeFailure } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button, Checkbox, Chip, EmptyState, Segmented, Select } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { defaultPrivacy, useSandboxRepos, type Privacy } from "./use-sandbox-repos";
import { TASKS_KEY } from "./use-sandbox-tasks";
import { GROUPS_KEY } from "./use-sandbox-groups";
import { hostQueryKey } from "../../api/hosts";
import { DEFAULT_TASK_ROLE, ROLE_LINE_MAX, TASK_ROLES, TASK_ROLE_LABELS, isTaskRole, withRoleLine, type TaskRole } from "./task-role";

/** The live source list behind the Ultracode checkbox: availability, reason and wake time of every matrix source. */
function UltracodeOptions() {
  const options = useQuery({
    queryKey: [`${hostQueryKey()}:sandbox-matrix-options`],
    queryFn: async (): Promise<MatrixOptions> => {
      const result = await sandboxApi.matrixOptions();
      if (result.kind !== "ok") throw new Error(describeFailure(result, "Could not load the matrix options"));
      return result.body;
    },
    refetchInterval: 30_000,
  });
  if (options.isPending) return <p className="sandbox-hint">Loading sources…</p>;
  if (options.isError) return <p className="sandbox-error" role="alert">{options.error.message}</p>;
  const list = options.data.options;
  const ready = list.filter((item) => item.available).length;
  return (
    <div className="sandbox-ultracode" aria-label="Matrix sources">
      <p className="sandbox-hint" role="note">{ready} of {list.length} sources run now. The others wait and start when they recover.</p>
      <ul className="sandbox-ultracode-list">
        {list.map((item) => (
          <li key={item.source}>
            <Chip status={item.available ? "done" : "waiting"}>{item.available ? "available" : item.quota}</Chip>{" "}
            <strong>{item.source}</strong> <span className="muted">{item.harness} · {item.model} · {item.kind}</span>
            {item.available ? null : <span className="sandbox-hint"> {item.reason ?? ""}{item.wake_at === null ? "" : `, wakes ${new Date(item.wake_at).toLocaleString()}`}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The new-task form: repo from the allow-list, title, description and the privacy default with its reason. */
export function TaskForm({ onCreated }: { readonly onCreated: (id: string) => void }) {
  const repos = useSandboxRepos();
  const push = useToast();
  const [repo, setRepo] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [extras, setExtras] = useState<readonly string[]>([]);
  const [privacy, setPrivacy] = useState<Privacy | null>(null);
  const [ultracode, setUltracode] = useState(false);
  const [issueless, setIssueless] = useState(false);
  const [role, setRole] = useState<TaskRole>(DEFAULT_TASK_ROLE);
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
    return <EmptyState title="No repositories allowed yet" action={<a className="button primary" href="#/sandbox/setup">Open Setup</a>}>{repos.message}</EmptyState>;
  }
  const selected = repos.repos.find((item) => item.full_name === repo) ?? repos.repos[0];
  if (selected === undefined) return null;
  const fallback = defaultPrivacy(selected);
  const chosen = privacy ?? fallback.value;
  const lockedPrivate = selected.privacy === "no-train";
  const others = repos.repos.filter((item) => item.full_name !== selected.full_name);
  const extraRepos = others.filter((item) => extras.includes(item.full_name));
  const group = extraRepos.length > 0;
  const picked = [selected, ...extraRepos];
  const valid = title.trim() !== "" && title.length <= TASK_TITLE_MAX && body.length + ROLE_LINE_MAX <= TASK_BODY_MAX;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError("");
    if (group) {
      const created = await sandboxApi.createTaskGroup({ repos: picked.map((item) => item.full_name), title: title.trim(), body: withRoleLine(body, role) });
      setBusy(false);
      if (created.kind !== "ok") {
        setError(describeFailure(created, "Could not create the task group"));
        return;
      }
      const failed = created.body.children.filter((child) => child.error !== null);
      if (failed.length > 0) push("error", `Not created for ${failed.map((child) => child.repo).join(", ")}: ${failed[0]?.error ?? ""}`);
      else push("ok", `Task group created for ${picked.length} repositories`);
      setTitle("");
      setBody("");
      setExtras([]);
      await queryClient.invalidateQueries({ queryKey: [`${hostQueryKey()}:${GROUPS_KEY}`] });
      await queryClient.invalidateQueries({ queryKey: [`${hostQueryKey()}:${TASKS_KEY}`] });
      return;
    }
    const result = await sandboxApi.createTask({ repo: selected.full_name, title: title.trim(), body: withRoleLine(body, role), privacy: chosen, ...(ultracode ? { ultracode: true } : {}), ...(issueless ? { issue: false } : {}) });
    setBusy(false);
    if (result.kind !== "ok") {
      setError(describeFailure(result, "Could not create the task"));
      return;
    }
    push("ok", `Task created for ${selected.full_name}`);
    setTitle("");
    setBody("");
    setPrivacy(null);
    setUltracode(false);
    await queryClient.invalidateQueries({ queryKey: [`${hostQueryKey()}:${TASKS_KEY}`] });
    onCreated(result.body.id);
  };

  return (
    <form className="sandbox-form" aria-label="New task" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <h2>New task</h2>
      <label className="sandbox-field"><span>Repository</span>
        <Select value={selected.full_name} aria-label="Repository" options={repos.repos.map((item) => ({ value: item.full_name, label: item.full_name }))} onChange={(next) => { setRepo(next); setPrivacy(null); setExtras((current) => current.filter((name) => name !== next)); }} />
      </label>
      {others.length === 0 ? null : (
        <fieldset className="sandbox-repo-picks">
          <legend>Also run on ({picked.length} of {TASK_GROUP_REPOS_MAX} repositories)</legend>
          {others.map((item) => {
            const on = extras.includes(item.full_name);
            const locked = item.privacy === "no-train";
            return (
              <div className="sandbox-repo-pick" key={item.full_name}>
                <Checkbox label={item.full_name} checked={on} disabled={!on && picked.length >= TASK_GROUP_REPOS_MAX}
                  onChange={(next) => setExtras((current) => (next ? [...current, item.full_name] : current.filter((name) => name !== item.full_name)))} />
                <Chip status={locked ? "done" : "waiting"} title={defaultPrivacy(item).reason}>{locked ? "no-train" : "may-train"}</Chip>
                {on && locked ? <span className="sandbox-hint">{defaultPrivacy(item).reason}</span> : null}
              </div>
            );
          })}
        </fieldset>
      )}
      <label className="sandbox-field"><span>Title</span>
        <input className="sandbox-input" value={title} maxLength={TASK_TITLE_MAX} onChange={(event) => setTitle(event.target.value)} placeholder="What should the agent do?" />
      </label>
      <label className="sandbox-field"><span>Description</span>
        <textarea className="sandbox-input" rows={5} value={body} maxLength={TASK_BODY_MAX - ROLE_LINE_MAX} onChange={(event) => setBody(event.target.value)} placeholder="Context, files, acceptance checks" />
      </label>
      <label className="sandbox-field"><span>Profile role</span>
        <Select value={role} aria-label="Profile role" options={TASK_ROLES.map((value) => ({ value, label: TASK_ROLE_LABELS[value] }))} onChange={(next) => { if (isTaskRole(next)) setRole(next); }} />
      </label>
      {group ? null : (
        <div className="sandbox-field">
          <Checkbox label="Ultracode (all available sources)" checked={ultracode} onChange={setUltracode} />
          {ultracode ? <UltracodeOptions /> : null}
          <Checkbox label="Issue-less (no GitHub issue in the repo)" checked={issueless} onChange={setIssueless} />
        </div>
      )}
      {group ? (
        <p className="sandbox-hint" role="note">One task per repository. Each repository keeps its own privacy policy, so a no-train repository never gets a model that may train.</p>
      ) : (
      <div className="sandbox-field"><span>Privacy</span>
        <Segmented label="Privacy" value={chosen} options={lockedPrivate ? [{ value: "no-train", label: "No-train" }] : [{ value: "any", label: "Any model" }, { value: "no-train", label: "No-train" }]} onChange={(next) => setPrivacy(next as Privacy)} />
        <p className="sandbox-hint"><Chip status={chosen === "no-train" ? "done" : "waiting"}>{chosen === "no-train" ? "no-train" : "may-train"}</Chip> {chosen === fallback.value ? fallback.reason : "Changed from the default for this task."}</p>
      </div>
      )}
      {error === "" ? null : <p className="sandbox-error" role="alert">{error}</p>}
      <Button variant="primary" type="submit" disabled={!valid || busy}>{busy ? "Creating…" : group ? `Create ${picked.length} tasks` : "Create task"}</Button>
    </form>
  );
}
