import { useSandboxVisible } from "../../api/queries";
import { selectedHostSnapshot } from "../../api/hosts";
import { PageHead } from "../../components";
import { DispatcherCard } from "./DispatcherCard";
import { readDispatcherReport, useDispatcherStatus } from "./dispatcher-status";
import { EgressCard } from "./EgressCard";
import { LlmHubCard } from "./LlmHubCard";
import { InstallCard } from "./InstallCard";
import { FreeKeysCard } from "./FreeKeysCard";
import { ModelPolicyCard } from "./ModelPolicyCard";
import { ReposCard } from "./ReposCard";
import { TokenCard } from "./TokenCard";
import { SharedFoldersCard } from "./SharedFoldersCard";
import "./sandbox.css";

/** One page for the sandbox setup: install, dispatcher, repositories, shared folders, egress and model policy. */
export function SetupPage() {
  const status = useDispatcherStatus();
  const { install } = useSandboxVisible();
  const report = readDispatcherReport(status.metrics);
  const host = selectedHostSnapshot();
  return (
    <div className="sbx-page">
      <PageHead title="Sandbox setup" subtitle={`Install, health and limits of the agent sandbox on ${host.name}.`} />
      <div className="sbx-grid">
        {install ? <InstallCard /> : null}
        <DispatcherCard status={status} />
        <TokenCard status={status} />
        <ReposCard github={report.github} />
        <ModelPolicyCard />
        <FreeKeysCard />
        <LlmHubCard />
        <SharedFoldersCard />
        <EgressCard egress={report.egress} ready={status.state === "ready"} />
      </div>
    </div>
  );
}
