import { useEffect, useState } from "react";

import type { DeployInfo } from "../../shared/types/build-info";
import { api } from "../api/client";
import { describeFailure } from "../api/result";
import { useToast } from "../components/Toast";
import { useBuild } from "./use-build";

export const UPDATE_POLL_MS = 3000;
export const UPDATE_WAIT_MS = 5 * 60_000;

/** Header text for the deploy state: "deployed abc1234 · 2 commits behind master · deploy failed: reason". */
export function deployText(d: DeployInfo | null | undefined): string {
  if (!d) return "";
  const parts: string[] = [];
  if (d.short !== null) parts.push(`deployed ${d.short}`);
  if (d.behind !== null && d.behind > 0) parts.push(`${d.behind} ${d.behind === 1 ? "commit" : "commits"} behind master`);
  if (d.failed !== null) parts.push(`deploy failed: ${d.failed}`);
  return parts.join(" · ");
}

/** Amber when master is ahead or the last deploy failed (never red: it is not an error state of a run). */
export function DeployBadge() {
  const build = useBuild();
  const toast = useToast();
  // The server head when the user pressed Update now; the page reloads once the server reports another one.
  const [pendingFrom, setPendingFrom] = useState<string | null>(null);
  const d = build.data?.deploy ?? null;
  const sha = build.data?.head ?? null;

  useEffect(() => {
    if (pendingFrom === null) return undefined;
    if (sha !== null && sha !== pendingFrom) {
      globalThis.location?.reload();
      return undefined;
    }
    const t = setInterval(() => void build.refetch(), UPDATE_POLL_MS);
    // deploy.ts exits without deploying while the commit's checks still run; stop waiting after the cap.
    const cap = setTimeout(() => setPendingFrom(null), UPDATE_WAIT_MS);
    return () => { clearInterval(t); clearTimeout(cap); };
  }, [pendingFrom, sha]); // eslint-disable-line react-hooks/exhaustive-deps

  const text = deployText(d);
  if (text === "" || d === null) return null;
  const warn = d.failed !== null || (d.behind ?? 0) > 0;
  const missing = d.missing ?? [];
  const update = async (): Promise<void> => {
    setPendingFrom(sha ?? "");
    const result = await api.requestDeploy();
    if (result.kind === "ok") {
      toast("ok", "Update started. The page reloads when the new build is live.");
      return;
    }
    setPendingFrom(null);
    toast("error", describeFailure(result, "Could not start update"));
  };
  return (
    <span className="deploy-badge-wrap">
      <details className="deploy-details">
        <summary className="deploy-badge" data-warn={warn ? "1" : undefined} title={d.deployed_at ?? ""}>{text}</summary>
        <div className="deploy-pop" role="dialog" aria-label="Deployed version">
          <p className="deploy-pop-head">
            Running <code>{d.short ?? "unknown"}</code>{d.deployed_at ? ` · deployed ${new Date(d.deployed_at).toLocaleString()}` : ""}
          </p>
          {missing.length === 0 ? (
            <p className="hint">Up to date with master.</p>
          ) : (
            <>
              <p className="hint">{`Not in this version (${d.behind ?? missing.length}):`}</p>
              <ul className="deploy-missing">
                {missing.map((c) => (
                  <li key={c.sha}><code>{c.sha.slice(0, 7)}</code> {c.subject}</li>
                ))}
              </ul>
            </>
          )}
          {d.failed !== null ? <p className="deploy-failed">{`Last deploy failed: ${d.failed}`}</p> : null}
        </div>
      </details>
      <button type="button" className="deploy-update" data-warn={warn ? "1" : undefined} disabled={pendingFrom !== null} onClick={() => void update()}>
        {pendingFrom !== null ? "Updating…" : "Update now"}
      </button>
    </span>
  );
}
