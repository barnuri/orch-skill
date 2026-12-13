import type { DeployInfo } from "../../shared/types/build-info";
import { apiBase } from "../api/hosts";
import { useBuild } from "./use-build";
import { useUpdateNow } from "./use-update-now";

export { UPDATE_POLL_MS, UPDATE_WAIT_MS } from "./use-update-now";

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
  const d = build.data?.deploy ?? null;
  const sha = build.data?.head ?? null;
  const update = useUpdateNow({ base: apiBase(), head: sha, refetch: build.refetch, reloadWhenDone: true });

  const text = deployText(d);
  if (text === "" || d === null) return null;
  const warn = d.failed !== null || (d.behind ?? 0) > 0;
  const missing = d.missing ?? [];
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
      <button type="button" className="deploy-update" data-warn={warn ? "1" : undefined} disabled={update.pending} onClick={() => void update.start()}>
        {update.pending ? "Updating…" : "Update now"}
      </button>
    </span>
  );
}
