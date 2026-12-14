import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { BuildInfo, DeployHistory as History } from "../../../shared/types/build-info";
import { api } from "../../api/client";
import { hostApiBase } from "../../api/hosts";
import { useSelectedHost } from "../../api/host-store";
import { describeFailure } from "../../api/result";
import { Button } from "../../components/Button";
import { useConfirm } from "../../components/ConfirmDialog";
import { PageHead } from "../../components/PageHead";
import { PageLoader } from "../../components/Skeleton";
import { useUpdateNow } from "../../shell/use-update-now";
import { DeployHistory } from "./DeployHistory";
import { HostDetail } from "./HostDetail";
import { HostsTable } from "./HostsTable";
import { SandboxUpdatePanel } from "./SandboxUpdatePanel";
import { isSandboxHostId } from "../../../shared/sandbox-host";
import { canSetUp, confirmBody, failingChecks, hostStatus, skipChecksConfirmBody, updateLabel } from "./updates-logic";
import { fetchHostBuild, hostBuildKey, useHostBuilds } from "./use-host-builds";
import "../pages.css";
import "./updates.css";

const HISTORY_UNAVAILABLE = "This host's orch server does not report deploy history yet. Update it to see it here.";

function Unreachable({ name, message, onRetry }: { name: string; message: string; onRetry: () => void }) {
  return (
    <section className="updates-section" aria-labelledby="updates-detail-title">
      <div className="section-heading"><h2 id="updates-detail-title">{name}</h2></div>
      <div className="page-error" role="alert"><h2>{name} is not available</h2><p>{message}</p><Button onClick={onRetry}>Try again</Button></div>
    </section>
  );
}

export function UpdatesPage() {
  const selected = useSelectedHost();
  const base = hostApiBase(selected.id);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const hosts = useHostBuilds();
  const build = useQuery({ queryKey: hostBuildKey(selected.id), queryFn: () => fetchHostBuild(selected.id), refetchInterval: 60_000 });
  const history = useQuery({ queryKey: ["updates", "history", selected.id], queryFn: () => api.getDeployHistory(base), refetchInterval: 60_000 });
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [skipChecks, setSkipChecks] = useState(false);
  useEffect(() => { setCheckError(null); setSkipChecks(false); }, [selected.id]);

  const result = build.data;
  const info: BuildInfo | null = result?.kind === "ok" ? result.body : null;
  const update = useUpdateNow({ base, head: info?.head ?? null, deployed: info?.deploy != null, refetch: build.refetch, reloadWhenDone: selected.id === "local" });
  const deployHistory: History | null = history.data?.kind === "ok" ? history.data.body : null;
  const historyProblem = history.data === undefined || history.data.kind === "ok" ? null : HISTORY_UNAVAILABLE;

  const check = async (): Promise<void> => {
    setChecking(true);
    setCheckError(null);
    const checked = await api.checkBuild(base);
    if (checked.kind === "ok") {
      queryClient.setQueryData(hostBuildKey(selected.id), checked);
      void history.refetch();
    } else {
      setCheckError(describeFailure(checked, "Could not check"));
    }
    setChecking(false);
  };
  const ask = async (): Promise<void> => {
    const failing = skipChecks ? failingChecks(info?.deploy?.failed) : null;
    const ok = await confirm({
      title: info !== null && canSetUp(info) ? `Set up updates on ${selected.name}?` : failing === null ? `Update ${selected.name}?` : `Update ${selected.name} and skip the GitHub checks?`,
      body: failing === null ? confirmBody(selected.name, info) : skipChecksConfirmBody(selected.name, failing),
      confirmLabel: failing === null ? updateLabel(info, "Update now") : "Skip checks and update",
      danger: false,
    });
    if (ok) await update.start(failing !== null);
  };

  return (
    <div className="updates-page page">
      <PageHead title="Updates" subtitle="Which version each host runs, what it is missing from master, and a way to update it." />
      <HostsTable hosts={hosts} />
      {isSandboxHostId(selected.id) ? <SandboxUpdatePanel key={selected.id} hostId={selected.id} hostName={selected.name} /> : null}
      {isSandboxHostId(selected.id) ? null : result === undefined ? <PageLoader label={`Loading ${selected.name}…`} onRetry={() => void build.refetch()} /> : null}
      {!isSandboxHostId(selected.id) && result !== undefined && info === null ? (
        <Unreachable name={selected.name} message={hostStatus(result, selected.id).message ?? "The host did not answer."} onRetry={() => void build.refetch()} />
      ) : null}
      {info !== null && !isSandboxHostId(selected.id) ? (
        <>
          <HostDetail hostName={selected.name} build={info} history={deployHistory} updating={update.pending} checking={checking} checkError={checkError} sandboxBlock={null} onCheck={() => void check()} skipChecks={skipChecks} onSkipChecks={setSkipChecks} onUpdate={() => void ask()} />
          <DeployHistory history={deployHistory} problem={historyProblem} />
        </>
      ) : null}
    </div>
  );
}
