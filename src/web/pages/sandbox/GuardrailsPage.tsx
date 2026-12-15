import { useQuery } from "@tanstack/react-query";
import { hostQueryKey } from "../../api/hosts";
import { sharedFoldersApi } from "../../api/sandbox";
import { Chip, PageHead } from "../../components";
import { POLL_MS } from "../../lib/constants";
import { readDispatcherReport, useDispatcherStatus } from "./dispatcher-status";
import { SetupCard } from "./SetupCard";
import { useBudget } from "./use-budget";
import { useSandboxOverview } from "./use-overview";
import { useSandboxRepos } from "./use-sandbox-repos";
import "./sandbox.css";
import "./overview.css";

type Tone = "done" | "skipped" | "error" | "waiting";
interface Guard {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly tone: Tone;
  readonly state: string;
  readonly detail?: string | undefined;
  readonly link?: { readonly href: string; readonly label: string };
}

/** Each guardrail with a plain explanation and the state the dispatcher reports now. */
export function GuardrailsPage() {
  const status = useDispatcherStatus();
  const report = readDispatcherReport(status.metrics);
  const overview = useSandboxOverview();
  const repos = useSandboxRepos();
  const { budget } = useBudget();
  const folders = useQuery({
    queryKey: [`${hostQueryKey()}:overview-folders`],
    queryFn: async () => {
      const reply = await sharedFoldersApi.list();
      if (reply.kind !== "ok") throw new Error(reply.kind === "failed" ? reply.message : "rejected");
      return reply.body.folders;
    },
    refetchInterval: POLL_MS,
  });
  const noTrain = repos.repos.filter((repo) => repo.privacy === "no-train").length;
  const merged = overview.data?.pull_requests.merged_by_sandbox ?? null;
  const limited = budget === null ? null : budget.sources.filter((source) => source.state !== "ready").length;
  const guards: readonly Guard[] = [
    {
      id: "never-merge",
      title: "Merges only where you allow it",
      why: "The sandbox opens pull requests and, by default, you merge every one. Auto-merge is off (global DENY) until you allow a repo in Setup > GitHub > Auto-merge. Even then it merges only its own PR that meets every safe condition, never pushes to a default branch, and a kill switch stops it at once.",
      tone: merged === null ? "skipped" : merged === 0 ? "done" : "error",
      state: merged === null ? "not reported" : `${merged} merged by the sandbox`,
    },
    {
      id: "branch-only",
      title: "Branch-only writes",
      why: "Work lands on its own sandbox branch. Nothing is written to an existing branch of yours.",
      tone: report.github === null ? "skipped" : "done",
      state: report.github === null ? "GitHub access not reported" : `Acts as ${report.github.account}`,
      detail:
        report.github === null
          ? undefined
          : `${report.github.repositories.length} repositories reachable${report.github.warnings.length === 0 ? "" : `, ${report.github.warnings.length} warning${report.github.warnings.length === 1 ? "" : "s"}`}`,
    },
    {
      id: "data-policy",
      title: "Data policy",
      why: "A no-train repository only uses model sources that do not train on your code. Other repositories may use any source.",
      tone: repos.state === "ready" ? "done" : "skipped",
      state:
        repos.state === "ready"
          ? `${noTrain} no-train, ${repos.repos.length - noTrain} may train`
          : repos.state === "loading"
            ? "loading"
            : "not available",
      link: { href: "#/sandbox/setup", label: "Change in Setup" },
    },
    {
      id: "egress",
      title: "Egress allow-list",
      why: "The worker may only reach hosts on the allow-list. In open mode it reaches the internet, except the blocked ranges.",
      tone: report.egress === null ? "skipped" : report.egress.mode === "open" ? "waiting" : "done",
      state: report.egress === null ? "not reported" : report.egress.mode === "open" ? "open mode" : "allow-list mode",
      detail:
        report.egress === null
          ? undefined
          : `${report.egress.blockedRanges.length} blocked ranges, ${report.egress.restrictedRepositories.length} restricted repositories`,
    },
    {
      id: "per-repo",
      title: "Per-repository rules",
      why: "Each repository has its own policy and access. Only the repositories you add can be read or changed.",
      tone: repos.state === "ready" ? "done" : "skipped",
      state: repos.state === "ready" ? `${repos.repos.length} repositories` : "not available",
      detail:
        folders.data === undefined
          ? undefined
          : folders.data.length === 0
            ? "No shared folders"
            : `Shared folders: ${folders.data.map((folder) => folder.name).join(", ")}`,
      link: { href: "#/sandbox/setup", label: "Edit repositories" },
    },
    {
      id: "rate-limits",
      title: "Rate limits",
      why: "Each model source has request and token limits. A source over its limit cools down and tasks wait for quota instead of failing.",
      tone: limited === null ? "skipped" : limited === 0 ? "done" : "waiting",
      state:
        limited === null
          ? "not reported"
          : limited === 0
            ? "every source ready"
            : `${limited} of ${budget?.sources.length ?? 0} sources limited`,
      link: { href: "#/sandbox/setup", label: "Open the budget board" },
    },
  ];
  return (
    <div className="sbx-page ov-page">
      <PageHead
        title="Guardrails"
        subtitle="What the sandbox may reach, what it never does and the state of each rule now."
      />
      <div className="gr-list">
        {guards.map((guard) => (
          <SetupCard
            key={guard.id}
            title={guard.title}
            hint={guard.why}
            aside={guard.link === undefined ? null : <a href={guard.link.href}>{guard.link.label}</a>}
          >
            <p className="sbx-line">
              <Chip status={guard.tone}>{guard.state}</Chip>
              {guard.detail === undefined ? null : <span className="sbx-muted">{guard.detail}</span>}
            </p>
          </SetupCard>
        ))}
      </div>
    </div>
  );
}
