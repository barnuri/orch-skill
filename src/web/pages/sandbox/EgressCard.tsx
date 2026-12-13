import { Chip } from "../../components";
import type { DispatcherReport } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";

/** What workers can reach on the internet, as the dispatcher reports it. */
export function EgressCard({ egress, ready }: { readonly egress: DispatcherReport["egress"]; readonly ready: boolean }) {
  return (
    <SetupCard title="Egress" hint="Workers reach the internet only through the egress proxy." aside={egress === null ? null : <Chip status={egress.mode === "open" ? "skipped" : "done"}>{egress.mode === "open" ? "open mode" : "allow-list mode"}</Chip>}>
      {egress === null ? (
        <p className="sbx-muted">{ready ? "The dispatcher does not report egress yet. Update the dispatcher image." : "Waiting for the dispatcher."}</p>
      ) : (
        <>
          <p className="sbx-line">{egress.mode === "open" ? "Any public host on ports 80 and 443." : "Only the hosts in the allow-list file."} The ranges below are blocked in every mode.</p>
          <ul className="sbx-ranges" aria-label="Blocked ranges">
            {egress.blockedRanges.map((range) => <li key={range}><code>{range}</code></li>)}
          </ul>
          {egress.restrictedRepositories.length === 0 ? null : <p className="sbx-line"><span className="sbx-key">Allow-list only</span> {egress.restrictedRepositories.join(", ")}</p>}
        </>
      )}
    </SetupCard>
  );
}
