import { PageLoader } from "../../components/Skeleton";
import { LiveWork, NeedsYou } from "./ActivityCards";
import { useSandboxOverview } from "./use-overview";

/** What moved off the Overview: items that need you and the tasks running now. */
export function ActivitySection() {
  const overview = useSandboxOverview();
  if (overview.state === "loading") return <PageLoader label="Loading live work…" onRetry={overview.refetch} />;
  if (overview.data === null) return null;
  return (
    <section className="rs-activity" aria-label="Needs you and live work">
      <NeedsYou data={overview.data} />
      <LiveWork data={overview.data} />
    </section>
  );
}
