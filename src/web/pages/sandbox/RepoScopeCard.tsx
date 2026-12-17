import { Checkbox } from "../../components/Checkbox";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SandboxRepoScope, SandboxRepoScopeUpdate } from "../../../shared/dto/sandbox";
import { hostQueryKey } from "../../api/hosts";
import { ApiFailure } from "../../api/queries";
import type { NonOk } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button, Chip } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { SetupCard } from "./SetupCard";
import { sandboxErrorText } from "./sandbox-error";

async function unwrap<T>(promise: Promise<{ kind: string } & ({ kind: "ok"; body: T } | object)>): Promise<T> {
  const result = (await promise) as { kind: string; body?: T };
  if (result.kind !== "ok") throw new ApiFailure(result as unknown as NonOk);
  return result.body as T;
}

/** Which repos the sandbox may work on: token mode or allow-list, deny list, allow filter, effective count and rate budget. */
export function RepoScopeCard() {
  const client = useQueryClient();
  const key = `${hostQueryKey()}:sandbox-repo-scope`;
  const [preview, setPreview] = useState(false);
  const [denyText, setDenyText] = useState("");
  const [allowText, setAllowText] = useState("");
  const scope = useQuery({ queryKey: [key], queryFn: () => unwrap<SandboxRepoScope>(sandboxApi.repoScope()) });
  const previewList = useQuery({
    queryKey: [key, "preview", scope.data?.effective ?? 0],
    enabled: preview,
    queryFn: () => unwrap(sandboxApi.listAccessibleRepos({ q: "", page: 1, allowedOnly: true })),
  });
  const change = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: [key] });
      await client.invalidateQueries({ queryKey: [`${hostQueryKey()}:sandbox-repo-access`] });
    },
  });
  const save = (patch: SandboxRepoScopeUpdate) => change.mutate(() => unwrap(sandboxApi.saveRepoScope(patch)));
  if (scope.isPending) return <SetupCard title="Repo scope" wide><PageLoader label="Loading scope…" onRetry={() => void scope.refetch()} /></SetupCard>;
  if (scope.isError) {
    return (
      <SetupCard title="Repo scope" wide>
        <div className="page-error" role="alert"><p className="muted">{sandboxErrorText(scope.error.message)}</p><Button onClick={() => void scope.refetch()}>Retry</Button></div>
      </SetupCard>
    );
  }
  const view = scope.data;
  const token = view.mode === "token";
  return (
    <SetupCard
      title="Repo scope"
      wide
      hint={token ? "The GitHub token decides: every repo it reaches, minus the deny list." : "Only the allow-list below may be used."}
      aside={<Chip status={token ? "done" : "skipped"}>{`${view.effective} effective`}</Chip>}
    >
      {view.warning === null ? null : <p className="sbx-line" role="alert" data-testid="scope-warning">{view.warning}</p>}
      {change.isError ? <p className="sbx-line" role="alert">{sandboxErrorText(change.error.message)}</p> : null}
      <p className="sbx-line"><span className="sbx-key">Mode</span> {view.mode} · {view.reachable} reachable · {view.writable} writable</p>
      <div className="sbx-repo-tools">
        <Button disabled={change.isPending} onClick={() => save({ mode: token ? "allowlist" : "token" })} aria-label={`Switch to ${token ? "allowlist" : "token"} mode`}>{token ? "Use allow-list only" : "Use token scope"}</Button>
        <Button disabled={change.isPending} onClick={() => change.mutate(() => unwrap(sandboxApi.refreshRepoScope()))}>Refresh</Button>
        <Button onClick={() => setPreview(!preview)} aria-pressed={preview}>{preview ? "Hide preview" : "Preview effective repos"}</Button>
      </div>
      <p className="sbx-line"><span className="sbx-key">Deny list</span> {view.deny.length === 0 ? "empty" : ""}</p>
      <ul className="sbx-rows" aria-label="Deny list">
        {view.deny.map((entry) => (
          <li key={entry} className="sbx-repo-row"><div className="sbx-repo-main"><strong>{entry}</strong></div><Button disabled={change.isPending} onClick={() => change.mutate(() => unwrap(sandboxApi.undenyRepo(entry)))} aria-label={`Remove ${entry} from the deny list`}>Remove</Button></li>
        ))}
      </ul>
      <form className="sbx-repo-tools" onSubmit={(event) => { event.preventDefault(); if (denyText.trim() !== "") { change.mutate(() => unwrap(sandboxApi.denyRepo(denyText.trim()))); setDenyText(""); } }}>
        <input className="sbx-repo-search" aria-label="Deny a repo or pattern" placeholder="owner/name or owner/*" value={denyText} onChange={(event) => setDenyText(event.target.value)} />
        <Button type="submit" disabled={change.isPending}>Deny</Button>
      </form>
      <p className="sbx-line"><span className="sbx-key">Allow filter</span> {view.allow.length === 0 ? "off (every reachable repo)" : view.allow.join(", ")}</p>
      <form className="sbx-repo-tools" onSubmit={(event) => { event.preventDefault(); save({ allow: allowText.split(",").map((part) => part.trim()).filter(Boolean) }); }}>
        <input className="sbx-repo-search" aria-label="Allow filter patterns" placeholder="comma list, empty = off" value={allowText} onChange={(event) => setAllowText(event.target.value)} />
        <Button type="submit" disabled={change.isPending}>Set filter</Button>
      </form>
      <div className="sbx-repo-tools">
        {([["exclude_archived", "Skip archived"], ["exclude_forks", "Skip forks"], ["exclude_disabled", "Skip disabled"]] as const).map(([field, label]) => (
          <span key={field} className="sbx-repo-only"><Checkbox label={label} checked={view[field]} onChange={(next) => save({ [field]: next })} /></span>
        ))}
      </div>
      <p className="sbx-line"><span className="sbx-key">Search budget</span> {view.search.calls} calls · {view.search.not_modified} unchanged · {view.search.rate_limited} limited{view.rate.blocked_until === null ? "" : ` · blocked until ${view.rate.blocked_until}`}</p>
      {preview ? (
        <ul className="sbx-rows sbx-repo-list" aria-label="Effective repos">
          {previewList.isPending ? <li className="muted">Loading…</li> : (previewList.data?.repos ?? []).map((repo) => (
            <li key={repo.full_name} className="sbx-repo-row" data-repo={repo.full_name}>
              <div className="sbx-repo-main"><strong>{repo.full_name}</strong><small>{repo.visibility} · {repo.privacy}{repo.push ? " · write access" : ""}</small></div>
              <Button disabled={change.isPending} onClick={() => change.mutate(() => unwrap(sandboxApi.denyRepo(repo.full_name)))} aria-label={`Deny ${repo.full_name}`}>Deny</Button>
            </li>
          ))}
        </ul>
      ) : null}
    </SetupCard>
  );
}
