import type { DeployInfo } from "../../shared/types/build-info";
import { useBuild } from "./use-build";

/** Header warning for the deploy state: "2 commits behind master · deploy failed: reason", or "" when up to date. */
export function deployText(d: DeployInfo | null | undefined): string {
  if (!d) return "";
  const parts: string[] = [];
  if (d.behind !== null && d.behind > 0) parts.push(`${d.behind} ${d.behind === 1 ? "commit" : "commits"} behind master`);
  if (d.failed !== null) parts.push(`deploy failed: ${d.failed}`);
  return parts.join(" · ");
}

/** Shown only when master is ahead or the last deploy failed; the sha and Update now are on the Updates page. */
export function DeployBadge() {
  const build = useBuild();
  const d = build.data?.deploy ?? null;

  const text = deployText(d);
  if (text === "" || d === null) return null;
  const missing = d.missing ?? [];
  return (
    <span className="deploy-badge-wrap">
      <details className="deploy-details">
        <summary className="deploy-badge" title={d.deployed_at ?? ""}>{text}</summary>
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
    </span>
  );
}
