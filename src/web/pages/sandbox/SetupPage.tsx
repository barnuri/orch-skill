import { Children, type ReactNode } from "react";
import { Disclosure } from "../../components";
import { useSandboxVisible } from "../../api/queries";
import { selectedHostSnapshot } from "../../api/hosts";
import { PageHead } from "../../components";
import { NoLocalSandbox } from "./NoLocalSandbox";
import { DispatcherCard } from "./DispatcherCard";
import { PersistenceCard } from "./PersistenceCard";
import { failingChecks, readDispatcherReport, useDispatcherStatus } from "./dispatcher-status";
import { BudgetCard } from "./BudgetCard";
import { WorkersCard } from "./WorkersCard";
import { EgressCard } from "./EgressCard";
import { LlmHubCard } from "./LlmHubCard";
import { InstallView } from "./InstallCard";
import { useInstaller } from "./use-installer";
import { AutoMergeCard } from "./AutoMergeCard";
import { SetupTabs } from "./SetupTabs";
import { SETUP_TABS, type SetupTab, type TabStates } from "./setup-tabs";
import { useSetupTab } from "./use-setup-tab";
import { readTokenStatus } from "./token-status";
import { FreeKeysCard } from "./FreeKeysCard";
import { HarnessLoginsCard } from "./HarnessLoginsCard";
import { SetupItemsCard } from "./SetupItemsCard";
import { RankingCard } from "./RankingCard";
import { ModelPolicyCard } from "./ModelPolicyCard";
import { ReposCard } from "./ReposCard";
import { RepoScopeCard } from "./RepoScopeCard";
import { TestReposCard } from "./TestReposCard";
import { TokenCard } from "./TokenCard";
import { SharedFoldersCard } from "./SharedFoldersCard";
import { SubTabs } from "./SubTabs";
import { SUB_TAB_LABEL, subTabsOf } from "./setup-subtabs";
import { useSubTab } from "./use-sub-tab";
import "./sandbox.css";

/** One page for the sandbox setup. A sticky tab strip shows one section at a time: install, dispatcher, GitHub, models, budget, folders, egress. */
export function SetupPage({ none = false }: { readonly none?: boolean }) {
  return none ? <NoLocalSetup /> : <FullSetup />;
}

/** No sandbox here: a calm state with the switch button. The install plan stays reachable behind a collapsed section. */
function NoLocalSetup() {
  const host = selectedHostSnapshot();
  const installer = useInstaller();
  return (
    <div className="sbx-page">
      <PageHead title="Sandbox setup" subtitle={`No sandbox is installed on ${host.name}.`} />
      <NoLocalSandbox />
      <section className="sbx-section" data-section="items"><div className="sbx-grid"><SetupItemsCard /></div></section>
      <section className="sbx-section" data-section="install">
        <Disclosure label="Install a sandbox on this PC">
          <div className="sbx-install-fold"><InstallView installer={installer} /></div>
        </Disclosure>
      </section>
    </div>
  );
}

function tabStates(installer: ReturnType<typeof useInstaller>, status: ReturnType<typeof useDispatcherStatus>, installVisible: boolean): TabStates {
  const report = readDispatcherReport(status.metrics);
  const token = readTokenStatus(status.metrics);
  const plan = installer.status?.plan ?? null;
  const todo = plan === null ? 0 : plan.rows.filter((row) => row.status === "missing" || row.status === "outdated").length;
  const installBad = installVisible && (installer.status?.state === "failed" || todo > 0);
  const checks = failingChecks(status).length;
  const tokenBad = token !== null && (token.patValid === false || token.warnings.length > 0);
  const neutral = { level: "neutral", count: null } as const;
  return {
    install: { level: installBad ? "attention" : installer.status?.state === "done" || (plan !== null && todo === 0) ? "ok" : "neutral", count: todo },
    items: neutral,
    dispatcher: { level: status.state === "ready" && checks === 0 ? "ok" : status.state === "loading" ? "neutral" : "attention", count: checks },
    github: { level: tokenBad ? "attention" : token === null ? "neutral" : "ok", count: token === null ? null : tokenBad ? Math.max(1, token.warnings.length) : token.repositories.length },
    models: neutral,
    budget: neutral,
    folders: neutral,
    egress: { level: report.egress === null ? "neutral" : "ok", count: null },
  };
}

function FullSetup() {
  const status = useDispatcherStatus();
  const installer = useInstaller();
  const { install } = useSandboxVisible();
  const report = readDispatcherReport(status.metrics);
  const host = selectedHostSnapshot();
  const available: readonly SetupTab[] = install ? SETUP_TABS : SETUP_TABS.filter((tab) => tab !== "install");
  const states = tabStates(installer, status, install);
  const settled = status.state !== "loading" && (!install || installer.status !== null);
  const { tab, select } = useSetupTab(states, available, settled);
  return (
    <div className="sbx-page">
      <PageHead title="Sandbox setup" subtitle={`Install, health and limits of the agent sandbox on ${host.name}.`} />
      <SetupTabs tabs={available} active={tab} states={states} onSelect={select} />
      <div className="sbx-tabpanel" role="tabpanel" id="sbx-tabpanel" aria-labelledby={`sbx-tab-${tab}`} data-tab={tab}>
        {tab === "install" ? (
          <Section id="install" title="Install" hint="Put the sandbox on this host and keep it current.">
            <InstallView installer={installer} />
          </Section>
        ) : null}
        {tab === "items" ? (
          <Section id="items" title="Owner items" hint="Keys, logins and prerequisites that only you can supply.">
            <SetupItemsCard />
          </Section>
        ) : null}
        {tab === "dispatcher" ? (
          <Section id="dispatcher" title="Dispatcher" hint="The service that runs tasks and chats.">
            <DispatcherCard status={status} />
            <PersistenceCard persistence={report.persistence} />
          </Section>
        ) : null}
        {tab === "github" ? <GitHubTab status={status} github={report.github} /> : null}
        {tab === "models" ? <ModelsTab /> : null}
        {tab === "budget" ? (
          <Section id="budget" title="Budget" hint="Limits and use of every source, and the order tasks take.">
            <BudgetCard />
            <WorkersCard />
          </Section>
        ) : null}
        {tab === "folders" ? (
          <Section id="folders" title="Shared folders" hint="Host folders the sandbox may read or write.">
            <SharedFoldersCard />
          </Section>
        ) : null}
        {tab === "egress" ? (
          <Section id="egress" title="Egress" hint="Where the sandbox may connect.">
            <EgressCard egress={report.egress} ready={status.state === "ready"} />
          </Section>
        ) : null}
      </div>
    </div>
  );
}

function GitHubTab({ status, github }: { readonly status: ReturnType<typeof useDispatcherStatus>; readonly github: ReturnType<typeof readDispatcherReport>["github"] }) {
  const { sub, select } = useSubTab("github");
  return (
    <SubSection tab="github" title="GitHub token and repositories" sub={sub} onSelect={select}>
      {sub === "token" ? <TokenCard status={status} /> : null}
      {sub === "repositories" ? <><RepoScopeCard /><TestReposCard /><ReposCard github={github} /></> : null}
      {sub === "auto-merge" ? <AutoMergeCard /> : null}
    </SubSection>
  );
}

function ModelsTab() {
  const { sub, select } = useSubTab("models");
  return (
    <SubSection tab="models" title="Models" sub={sub} onSelect={select}>
      {sub === "policy" ? <ModelPolicyCard /> : null}
      {sub === "keys" ? <><FreeKeysCard /><LlmHubCard /></> : null}
      {sub === "ranking" ? <RankingCard /> : null}
      {sub === "logins" ? <HarnessLoginsCard /> : null}
    </SubSection>
  );
}

/** A Setup tab with a pill strip of sub-tabs. The strip names the section, so the section heading is hidden. */
function SubSection({ tab, title, sub, onSelect, children }: { readonly tab: "github" | "models"; readonly title: string; readonly sub: string; readonly onSelect: (sub: string) => void; readonly children: ReactNode }) {
  return (
    <section className="sbx-section" aria-labelledby={`sbx-sec-${tab}`} data-section={tab} data-sub={sub}>
      <header className="sbx-section-head"><h2 id={`sbx-sec-${tab}`}>{title}</h2><p>{SUB_TAB_LABEL[sub]}</p></header>
      <SubTabs label={`${title} sections`} subs={subTabsOf(tab)} active={sub} onSelect={onSelect} />
      <div className="sbx-grid sbx-subpanel" role="tabpanel" aria-labelledby={`sbx-sub-${sub}`}>{children}</div>
    </section>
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
