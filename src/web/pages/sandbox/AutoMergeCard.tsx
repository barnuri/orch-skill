import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { AutoMergeView } from "../../../shared/dto/sandbox";
import { hostQueryKey } from "../../api/hosts";
import { ApiFailure } from "../../api/queries";
import type { NonOk } from "../../api/result";
import { sandboxApi } from "../../api/sandbox";
import { Button, Chip } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { rel } from "../../lib/format";
import { SetupCard } from "./SetupCard";
import { sandboxErrorText } from "./sandbox-error";

async function unwrap<T>(promise: Promise<unknown>): Promise<T> {
  const result = (await promise) as { kind: string; body?: T };
  if (result.kind !== "ok") throw new ApiFailure(result as unknown as NonOk);
  return result.body as T;
}

type Mode = "inherit" | "allow" | "deny";

/** Auto-merge policy: the global switch, a per-repo rule table, the effective policy of each repo, the kill switch and the audit. */
export function AutoMergeCard() {
  const client = useQueryClient();
  const key = `${hostQueryKey()}:sandbox-automerge`;
  const [search, setSearch] = useState("");
  const [pattern, setPattern] = useState("");
  const view = useQuery({ queryKey: [key], queryFn: () => unwrap<AutoMergeView>(sandboxApi.autoMerge()) });
  const token = useQuery({ queryKey: [key, "token"], queryFn: () => unwrap<{ warning: string | null }>(sandboxApi.autoMergeToken()) });
  const audit = useQuery({ queryKey: [key, "audit"], queryFn: () => unwrap<{ audit: { at: string; actor: string; action: string; old: unknown; new: unknown }[] }>(sandboxApi.autoMergeAudit()) });
  const change = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => client.invalidateQueries({ queryKey: [key] }),
  });
  const title = "Auto-merge";
  if (view.isPending) return <SetupCard title={title} wide><PageLoader label="Loading auto-merge policy…" onRetry={() => void view.refetch()} /></SetupCard>;
  if (view.isError) {
    return (
      <SetupCard title={title} wide>
        <div className="page-error" role="alert"><p className="muted">{sandboxErrorText(view.error.message)}</p><Button onClick={() => void view.refetch()}>Retry</Button></div>
      </SetupCard>
    );
  }
  const data = view.data;
  const on = data.global === "allow" && !data.stopped;
  const ruleOf = (repo: string) => data.rules.find((rule) => rule.pattern.toLowerCase() === repo.toLowerCase())?.mode ?? "inherit";
  const setRule = (target: string, mode: Mode) => change.mutate(() => unwrap(sandboxApi.autoMergeRule({ pattern: target, mode })));
  const repos = data.repos.filter((entry) => entry.repo.toLowerCase().includes(search.trim().toLowerCase()));
  const patterns = data.rules.filter((rule) => rule.pattern.includes("*"));
  return (
    <SetupCard
      title={title}
      wide
      hint="Off by default: the sandbox opens the PR and you merge it. Allow a repo and it merges its own PR when every safe condition holds."
      aside={<Chip status={data.stopped ? "partial" : on ? "running" : "skipped"}>{data.stopped ? "STOPPED" : data.global === "allow" ? "ON for all repos" : "OFF (DENY)"}</Chip>}
    >
      {change.isError ? <p className="sbx-line" role="alert">{sandboxErrorText(change.error.message)}</p> : null}
      {token.data?.warning ? <p className="sbx-line" role="alert" data-testid="automerge-token-warning">{token.data.warning}</p> : null}
      <p className="sbx-line" data-testid="automerge-state">
        <strong style={{ fontSize: "1.25rem" }}>{data.stopped ? "Stopped: nothing merges" : data.global === "allow" ? "Global: ALLOW" : "Global: DENY"}</strong>
      </p>
      <div className="sbx-repo-tools">
        <Button disabled={change.isPending} onClick={() => change.mutate(() => unwrap(sandboxApi.autoMergeSettings({ global: data.global === "allow" ? "deny" : "allow" })))}>
          {data.global === "allow" ? "Set global DENY" : "Set global ALLOW"}
        </Button>
        {data.stopped ? (
          <Button disabled={change.isPending} onClick={() => change.mutate(() => unwrap(sandboxApi.autoMergeResume()))}>Resume auto-merge</Button>
        ) : (
          <Button disabled={change.isPending} onClick={() => change.mutate(() => unwrap(sandboxApi.autoMergeStop()))}>Stop all auto-merge now</Button>
        )}
      </div>
      <p className="sbx-line sbx-muted">Caps: {data.limits.maxChangedLines} lines, {data.limits.maxFiles} files, {data.limits.method}. Rate: {data.max_per_hour_per_repo}/hour per repo, {data.max_per_day_global}/day.</p>
      <p className="sbx-line"><span className="sbx-key">Rule by pattern</span></p>
      <div className="sbx-repo-tools">
        <input aria-label="Repo or pattern" placeholder="owner/name or owner/prefix*" value={pattern} onChange={(event) => setPattern(event.target.value)} />
        <Button disabled={change.isPending || pattern.trim() === ""} onClick={() => setRule(pattern.trim(), "allow")}>Allow</Button>
        <Button disabled={change.isPending || pattern.trim() === ""} onClick={() => setRule(pattern.trim(), "deny")}>Deny</Button>
      </div>
      <ul className="sbx-rows" aria-label="Pattern rules">
        {patterns.map((rule) => (
          <li key={rule.pattern} className="sbx-repo-row"><div className="sbx-repo-main"><strong>{rule.pattern}</strong> {rule.mode}</div><Button disabled={change.isPending} onClick={() => change.mutate(() => unwrap(sandboxApi.autoMergeRemoveRule(rule.pattern)))}>Remove</Button></li>
        ))}
      </ul>
      <p className="sbx-line"><span className="sbx-key">Repos</span> {repos.length} shown</p>
      <input aria-label="Search repos" placeholder="Search repos" value={search} onChange={(event) => setSearch(event.target.value)} />
      <ul className="sbx-rows" aria-label="Per-repo auto-merge">
        {repos.slice(0, 100).map((entry) => (
          <li key={entry.repo} className="sbx-repo-row">
            <div className="sbx-repo-main">
              <strong>{entry.repo}</strong>
              <span className="sbx-muted" title={entry.reason}> {entry.allowed ? "merges" : "stays open"}: {entry.reason}</span>
            </div>
            <select aria-label={`Rule for ${entry.repo}`} value={ruleOf(entry.repo)} disabled={change.isPending} onChange={(event) => setRule(entry.repo, event.target.value as Mode)}>
              <option value="inherit">inherit ({data.global})</option>
              <option value="allow">allow</option>
              <option value="deny">deny</option>
            </select>
          </li>
        ))}
      </ul>
      <details>
        <summary>Audit ({audit.data?.audit.length ?? 0})</summary>
        <ul className="sbx-rows" aria-label="Auto-merge audit">
          {(audit.data?.audit ?? []).slice(0, 30).map((entry, index) => (
            <li key={`${entry.at}${index}`} className="sbx-repo-row"><div className="sbx-repo-main"><strong>{entry.action}</strong> by {entry.actor} <span className="sbx-muted">{rel(entry.at)}: {JSON.stringify(entry.old)} → {JSON.stringify(entry.new)}</span></div></li>
          ))}
        </ul>
      </details>
    </SetupCard>
  );
}
