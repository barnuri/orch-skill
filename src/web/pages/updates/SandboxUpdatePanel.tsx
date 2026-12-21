import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { UpdateHistoryItem, UpdateStatus } from "../../../shared/dto/sandbox-update";
import { sandboxParentId } from "../../../shared/sandbox-host";
import { LOCAL_HOST, selectHost } from "../../api/hosts";
import { updateApi } from "../../api/sandbox";
import { describeFailure } from "../../api/result";
import { Button } from "../../components/Button";
import { useConfirm } from "../../components/ConfirmDialog";
import { useToast } from "../../components/Toast";
import { AutoUpdateSettings } from "./AutoUpdateSettings";
import { when } from "./format";
import { sandboxConfirmBody, sandboxPressBlock } from "./updates-logic";

const POLL_BUSY_MS = 3000;
const POLL_IDLE_MS = 30_000;

function HistoryList({ items }: { items: readonly UpdateHistoryItem[] }) {
  if (items.length === 0) return <p className="hint">No update has run on this host yet.</p>;
  return (
    <ul className="updates-history" data-testid="sandbox-history">
      {items.map((item) => (
        <li key={item.at} className={item.ok ? "is-ok" : "is-failed"}>
          <span className="updates-history-mark" aria-hidden="true" />
          <span className="updates-history-main">
            <strong>{item.ok ? "Updated" : item.rolledBack ? "Rolled back" : "Failed"}</strong>{" "}
            {item.applied.map((a) => <code key={a.id}>{a.id} {a.tag} </code>)}
            <span className={item.ok ? "updates-meta" : "updates-fail-reason"}> {item.message}</span>
            {item.ok || item.fix === null ? null : <span className="updates-meta"> Fix: {item.fix}</span>}
          </span>
          <time dateTime={item.at}>{when(item.at)}</time>
        </li>
      ))}
    </ul>
  );
}

/** The Update panel of an Agent Sandbox host: what each image lacks, the Update button, progress, errors and history. */
export function SandboxUpdatePanel({ hostId, hostName }: { hostId: string; hostName: string }) {
  const confirm = useConfirm();
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const query = useQuery({
    queryKey: ["updates", "sandbox", hostId],
    queryFn: () => updateApi.status(hostId),
    refetchInterval: (q) => {
      const body = q.state.data?.kind === "ok" ? q.state.data.body : null;
      return body?.state === "running" || body?.state === "checking" ? POLL_BUSY_MS : POLL_IDLE_MS;
    },
  });
  const lastOk = useRef<UpdateStatus | null>(null);
  const result = query.data;
  if (result?.kind === "ok") lastOk.current = result.body;
  const reconnecting = result !== undefined && result.kind !== "ok" && lastOk.current !== null;
  const status = result?.kind === "ok" ? result.body : lastOk.current;
  const unsupported = result?.kind === "error" && result.status === 404;
  const problem = result !== undefined && result.kind !== "ok" && !unsupported && !reconnecting ? describeFailure(result, "Could not read the update state") : null;
  const block = sandboxPressBlock(status, unsupported, hostName);
  const running = status?.state === "running" || starting;
  const log = useRef<HTMLPreElement>(null);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [status?.lineCount]);

  const press = async (): Promise<void> => {
    if (status?.plan == null) return;
    const ok = await confirm({ title: `Update ${hostName}?`, body: sandboxConfirmBody(status.plan), confirmLabel: "Update now", danger: false });
    if (!ok) return;
    setStarting(true);
    const started = await updateApi.start(hostId, { confirmRunningTasks: status.plan.runningTasks.length > 0 });
    setStarting(false);
    if (started.kind === "ok") toast("ok", "Update started.");
    else toast("error", describeFailure(started, "Could not start the update"));
    void query.refetch();
  };

  const parentId = sandboxParentId(hostId) ?? LOCAL_HOST.id;
  const parentName = hostName.replace(/ - Agent Sandbox$/, "");
  const openParent = (): void => selectHost(parentId === LOCAL_HOST.id ? LOCAL_HOST : { id: parentId, name: parentName });

  return (
    <section aria-labelledby="updates-detail-title" className="updates-section" data-testid="sandbox-update">
      <div className="section-heading">
        <h2 id="updates-detail-title">{hostName}</h2>
        <span className="updates-actions">
          <Button disabled={running} onClick={() => void query.refetch()}>Check now</Button>
          <Button variant="primary" disabled={block !== null || running} title={block ?? undefined} onClick={() => void press()}>{running ? "Updating…" : "Update now"}</Button>
        </span>
      </div>
      <AutoUpdateSettings hostId={hostId} />
      {status?.reconciler?.state === "drift" || (status?.reconciler?.drift.length ?? 0) > 0 ? (
        <div className="updates-fail" role="alert" data-testid="sandbox-reconciler-drift">
          <strong>Auto-deploy drift.</strong> Desired {status?.reconciler?.report?.desiredSha ?? "revision"} is not fully deployed.
          <ul>{status?.reconciler?.drift.map((item) => <li key={item.name}><code>{item.name}</code>: {item.actual ?? "absent"} → {item.desired}</li>)}</ul>
        </div>
      ) : null}
      {status?.reconciler?.state === "error" ? <p className="updates-fail" role="alert" data-testid="sandbox-reconciler-error"><strong>Auto-deploy failed.</strong> {status.reconciler.error}</p> : null}
      {status?.plan?.drift === undefined || status.plan.drift.length === 0 ? null : (
        <div className="updates-fail" role="alert" data-testid="sandbox-drift">
          <strong>Reconciliation drift.</strong>
          <ul>{status.plan.drift.map((item, index) => <li key={`${index}-${item.kind}`}><code>{item.kind}</code>: {item.actual} → {item.desired}. {item.action}</li>)}</ul>
        </div>
      )}
      {status?.plan?.healthy === false ? <p className="updates-fail" role="alert">The stack is unhealthy. Repair health before applying an update.</p> : null}
      {status?.plan?.imagesVerified === false ? <p className="updates-fail" role="alert">An image is mutable or unverified. Rebuild it from origin/master before applying an update.</p> : null}
      {block !== null && !running ? <p className="hint" data-testid="update-reason">{block}</p> : null}
      <p className="hint" data-testid="parent-orch-link">
        The sandbox update runs on the orch of {parentName}. {unsupported ? <Button variant="primary" onClick={openParent}>Update orch on {parentName}</Button> : <Button onClick={openParent}>Orch update of {parentName}</Button>}
      </p>
      {reconnecting ? <p className="hint" role="status" data-testid="update-reconnecting">Reconnecting… showing the last progress.</p> : null}
      {problem === null ? null : <p className="updates-error" role="alert">{problem}</p>}
      {status?.state === "failed" ? (
        <div className="updates-fail" role="alert" data-testid="sandbox-failed">
          <strong>{status.rolledBack ? "Update failed and was rolled back." : "Update failed."}</strong> <span className="updates-fail-reason">{status.message}</span>
          {status.fix === null ? null : <p>Fix: {status.fix}</p>}
        </div>
      ) : null}
      {status?.state === "blocked" ? (
        <div className="updates-busy" role="alert" data-testid="sandbox-blocked"><strong>Not started.</strong> {status.message}{status.fix === null ? "" : ` ${status.fix}`}</div>
      ) : null}
      {status?.state === "done" ? (
        <div className="updates-busy" role="status" data-testid="sandbox-done">
          <strong>{status.plan?.rows.some((r) => r.state === "behind") ? "Last update finished." : "Updated."}</strong> {status.message}
        </div>
      ) : null}
      {status?.plan != null && status.plan.runningTasks.length > 0 ? (
        <p className="updates-busy" role="status"><strong>Busy.</strong> {status.plan.runningTasks.length} running: {status.plan.runningTasks.map((t) => t.name).join(", ")}. Update asks you to confirm.</p>
      ) : null}

      {status?.plan == null ? null : (
        <>
          <h3 className="updates-sub">Images</h3>
          {status.plan.rows.map((row) => (
            <div key={row.id} className="sandbox-image" data-state={row.state}>
              <p><strong>{row.label}</strong> <code>{row.runningSha ?? row.runningRef}</code> → <code>{row.masterSha?.slice(0, 7) ?? "?"}</code> <span className="updates-meta">{row.state === "current" ? "Up to date" : row.state === "behind" ? (row.missingTotal > 0 ? `Behind by ${row.missingTotal}` : "Behind master") : "Unknown version, rebuilt on update"}</span></p>
              {row.note === null ? null : <p className="hint">{row.note}</p>}
              {row.missing.length === 0 ? null : (
                <ul className="updates-commits">
                  {row.missing.map((c) => (
                    <li key={c.sha}>
                      <a href={c.url} target="_blank" rel="noopener noreferrer"><code>{c.sha.slice(0, 7)}</code></a>
                      <span className="updates-commit-subject">{c.subject}</span>
                      <span className="updates-meta">{c.author === "" ? "" : `${c.author} · `}{when(c.date)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </>
      )}

      {running || (status !== null && status.lines.length > 0) ? (
        <>
          <h3 className="updates-sub">{running ? "Progress" : "Last run output"}</h3>
          <pre ref={log} className="sandbox-update-log" data-testid="sandbox-log" aria-live="polite">{status?.lines.join("\n") ?? "Starting…"}</pre>
        </>
      ) : null}

      <h3 className="updates-sub">Update history</h3>
      <HistoryList items={status?.history ?? []} />
    </section>
  );
}
