import type { DeployHistory as History } from "../../../shared/types/build-info";
import { when } from "./format";

interface Props {
  history: History | null;
  /** Set when the host could not give its history; the page says why instead of an empty list. */
  problem: string | null;
}

export function DeployHistory({ history, problem }: Props) {
  return (
    <section aria-labelledby="updates-history-title" className="updates-section">
      <div className="section-heading"><h2 id="updates-history-title">Deploy history</h2><span className="mono">last 10</span></div>
      {problem !== null ? <p className="hint" role="status">{problem}</p> : null}
      {problem === null && history !== null && history.items.length === 0 ? <p className="hint">No deploy has run on this host yet.</p> : null}
      {history !== null && history.items.length > 0 ? (
        <ul className="updates-history">
          {history.items.map((item) => (
            <li key={`${item.at}-${item.sha ?? ""}`} className={item.ok ? "is-ok" : "is-failed"}>
              <span className="updates-history-mark" aria-hidden="true" />
              <span className="updates-history-main">
                <strong>{item.ok ? "Deployed" : "Failed"}</strong>{" "}
                <code>{item.short ?? "—"}</code>
                {item.ref === null ? null : <span className="updates-meta"> · {item.ref}</span>}
                {item.skipped_checks === null ? null : <span className="updates-meta" data-testid="history-skipped"> · {item.skipped_checks}{item.skipped_detail === null ? "" : ` (${item.skipped_detail})`}</span>}
                {item.reason === null ? null : <span className="updates-fail-reason"> {item.reason}</span>}
                {item.checks_url === null ? null : <> <a href={item.checks_url} target="_blank" rel="noopener noreferrer">GitHub checks</a></>}
              </span>
              <time dateTime={item.at}>{when(item.at)}</time>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
