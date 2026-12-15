import { Children, type ReactNode } from "react";
import { useSandboxVisible } from "../../api/queries";
import { selectedHostSnapshot } from "../../api/hosts";
import { PageHead } from "../../components";
import { NoLocalSandbox } from "./NoLocalSandbox";
import { DispatcherCard } from "./DispatcherCard";
import { readDispatcherReport, useDispatcherStatus } from "./dispatcher-status";
import { BudgetCard } from "./BudgetCard";
import { WorkersCard } from "./WorkersCard";
import { EgressCard } from "./EgressCard";
import { LlmHubCard } from "./LlmHubCard";
import { InstallCard } from "./InstallCard";
import { FreeKeysCard } from "./FreeKeysCard";
import { HarnessLoginsCard } from "./HarnessLoginsCard";
import { RankingCard } from "./RankingCard";
import { ModelPolicyCard } from "./ModelPolicyCard";
import { ReposCard } from "./ReposCard";
import { RepoScopeCard } from "./RepoScopeCard";
import { TokenCard } from "./TokenCard";
import { SharedFoldersCard } from "./SharedFoldersCard";
import "./sandbox.css";

/** One page for the sandbox setup: install, dispatcher, repositories, shared folders, egress and model policy. */
export function SetupPage({ none = false }: { readonly none?: boolean }) {
  return none ? <NoLocalSetup /> : <FullSetup />;
}

/** No sandbox here: the Install card stays, every card that reads the dispatcher gives way to the empty state. */
function NoLocalSetup() {
  const host = selectedHostSnapshot();
  return (
    <div className="sbx-page">
      <PageHead title="Sandbox setup" subtitle={`Install the agent sandbox on ${host.name}.`} />
      <Section id="install" title="Install" hint="Put the sandbox on this host and keep it current.">
        <InstallCard />
      </Section>
      <NoLocalSandbox />
    </div>
  );
}

function FullSetup() {
  const status = useDispatcherStatus();
  const { install } = useSandboxVisible();
  const report = readDispatcherReport(status.metrics);
  const host = selectedHostSnapshot();
  return (
    <div className="sbx-page">
      <PageHead title="Sandbox setup" subtitle={`Install, health and limits of the agent sandbox on ${host.name}.`} />
      {install ? (
        <Section id="install" title="Install" hint="Put the sandbox on this host and keep it current.">
          <InstallCard />
        </Section>
      ) : null}
      <Section id="dispatcher" title="Dispatcher" hint="The service that runs tasks and chats.">
        <DispatcherCard status={status} />
      </Section>
      <Section id="github" title="GitHub token and repositories" hint="What the token reaches and what tasks may use.">
        <TokenCard status={status} />
        <RepoScopeCard />
        <ReposCard github={report.github} />
      </Section>
      <Section id="models" title="Models" hint="Which models each repository may use, free provider keys and the in-cluster hub.">
        <BudgetCard />
        <WorkersCard />
        <ModelPolicyCard />
        <FreeKeysCard />
        <RankingCard />
        <HarnessLoginsCard />
        <LlmHubCard />
      </Section>
      <Section id="folders" title="Shared folders" hint="Host folders the sandbox may read or write.">
        <SharedFoldersCard />
      </Section>
      <Section id="egress" title="Egress" hint="Where the sandbox may connect.">
        <EgressCard egress={report.egress} ready={status.state === "ready"} />
      </Section>
    </div>
  );
}

function Section({ id, title, hint, children }: { readonly id: string; readonly title: string; readonly hint: string; readonly children: ReactNode }) {
  return (
    <section className="sbx-section" aria-labelledby={`sbx-sec-${id}`} data-section={id} data-single={Children.count(children) === 1 ? "" : undefined}>
      <header className="sbx-section-head">
        <h2 id={`sbx-sec-${id}`}>{title}</h2>
        <p>{hint}</p>
      </header>
      <div className="sbx-grid">{children}</div>
    </section>
  );
}
