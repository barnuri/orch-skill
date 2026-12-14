import { useQuery, useQueryClient } from "@tanstack/react-query";

import { updateApi } from "../../api/sandbox";
import { isSandboxHostId } from "../../../shared/sandbox-host";

import { hostApiBase, LOCAL_HOST } from "../../api/hosts";
import { Button } from "../../components/Button";
import { useConfirm } from "../../components/ConfirmDialog";
import { useUpdateNow } from "../../shell/use-update-now";
import { commitWord } from "./format";
import { canSetUp, confirmBody, hostStatus, manualCommand, sandboxRowSummary, sandboxUpdateBlock, updateLabel } from "./updates-logic";
import { fetchHostBuild, hostBuildKey } from "./use-host-builds";
import type { HostBuild } from "./use-host-builds";

interface Props {
  host: HostBuild;
  viewing: boolean;
  onView: () => void;
}

/** Why the row's Update button is off, or null when it can start. */
function updateBlock(host: HostBuild): string | null {
  const result = host.result;
  if (result === undefined) return "Waiting for the host.";
  if (result.kind !== "ok") return "The host does not answer, so it cannot be updated from here.";
  if (result.body.deploy === null && canSetUp(result.body)) return null;
  if (result.body.deploy === null) return `This host has no deploy checkout, and its server cannot create one. Run \`${manualCommand(result.body)}\` on it.`;
  if (!result.body.update.available) return result.body.update.reason ?? "Update is not available on this host.";
  const state = hostStatus(result, host.id).state;
  if (state === "current") return "Already up to date.";
  return null;
}

export function HostRow({ host, viewing, onView }: Props) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const build = host.result?.kind === "ok" ? host.result.body : null;
  const refetch = async (): Promise<void> => {
    queryClient.setQueryData(hostBuildKey(host.id), await fetchHostBuild(host.id));
  };
  const update = useUpdateNow({ base: hostApiBase(host.id), head: build?.head ?? null, deployed: build?.deploy != null, refetch, reloadWhenDone: host.id === LOCAL_HOST.id });
  const status = host.result === undefined ? null : hostStatus(host.result, host.id);
  const isSandbox = isSandboxHostId(host.id);
  const sandbox = useQuery({ queryKey: ["updates", "sandbox", host.id], queryFn: () => updateApi.status(host.id), enabled: isSandbox, refetchInterval: 30_000 });
  const sandboxStatus = sandbox.data?.kind === "ok" ? sandbox.data.body : null;
  const summary = isSandbox ? sandboxRowSummary(sandboxStatus) : null;
  const block = updateBlock(host);
  const ask = async (): Promise<void> => {
    const ok = await confirm({ title: `Update ${host.name}?`, body: confirmBody(host.name, build), confirmLabel: updateLabel(build, "Update now"), danger: false });
    if (ok) await update.start();
  };
  const behind = build?.deploy?.behind ?? null;
  return (
    <tr className="updates-host-row" data-state={status?.state ?? "loading"} data-viewing={viewing ? "1" : undefined}>
      <th scope="row">
        <button type="button" className="updates-host-name" onClick={onView} aria-pressed={viewing} title={`Show ${host.name} below`}>{host.name}</button>
        {host.label === null ? null : <span className="updates-host-label">{host.label}</span>}
        {host.address === null ? null : <code>{host.address}</code>}
      </th>
      <td className="mono">{summary !== null ? summary.version : build?.deploy?.short ?? "—"}</td>
      <td className="mono">{summary !== null ? summary.behind : behind === null ? "—" : behind}</td>
      <td>
        {status === null ? <span className="updates-state is-loading">Checking…</span> : <span className={`updates-state is-${status.state === "unreachable" ? "error" : status.state}`}><span className="dot" aria-hidden="true" />{summary !== null ? summary.state : status.label}</span>}
        {status !== null && status.message !== null ? <p className="updates-row-note" role={status.state === "unreachable" ? "alert" : undefined}>{status.message}</p> : null}
      </td>
      <td className="updates-row-action">
        {sandboxUpdateBlock(host.id) !== null ? <Button variant="primary" onClick={() => { onView(); setTimeout(() => document.getElementById("updates-detail-title")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); }}>Review and update</Button> : <Button variant="primary" disabled={block !== null || update.pending} title={block ?? undefined} onClick={() => void ask()}>{update.pending ? "Updating…" : updateLabel(build, "Update")}</Button>}
        {block !== null && build !== null && sandboxUpdateBlock(host.id) === null && (build.deploy === null || !build.update.available) ? <p className="updates-row-note">{block}</p> : null}
        {behind !== null && behind > 0 ? <span className="visually-hidden">{commitWord(behind)} behind</span> : null}
      </td>
    </tr>
  );
}
