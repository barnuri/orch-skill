import { Checkbox, Select } from "../../components";
import { useQuery } from "@tanstack/react-query";

import { updateApi } from "../../api/sandbox";
import { describeFailure } from "../../api/result";
import { useToast } from "../../components/Toast";
import { when } from "./format";

/** Auto update of one sandbox host: behind N, last auto update, next check, and the on/off switch with its interval. */
export function AutoUpdateSettings({ hostId }: { hostId: string }) {
  const toast = useToast();
  const query = useQuery({ queryKey: ["updates", "sandbox-auto", hostId], queryFn: () => updateApi.auto(hostId), refetchInterval: 30_000 });
  const auto = query.data?.kind === "ok" ? query.data.body : null;
  if (auto === null) return null;
  const save = async (enabled: boolean, intervalMinutes: number): Promise<void> => {
    const saved = await updateApi.saveAuto(hostId, enabled ? { enabled, intervalMinutes, approval: "owner-enabled" } : { enabled, intervalMinutes });
    if (saved.kind === "ok") toast("ok", enabled ? `Auto update on, every ${intervalMinutes} min.` : "Auto update off.");
    else toast("error", describeFailure(saved, "Could not save the auto update"));
    void query.refetch();
  };
  const last = auto.audit[0];
  return (
    <div className="updates-busy" data-testid="sandbox-auto">
      {auto.enabled ? null : <p className="hint">Off by default. The owner must enable automatic updates.</p>}
      <p>
        <strong>Behind {auto.behind}</strong> · Last auto update: {auto.lastAutoUpdateAt === null ? "never" : when(auto.lastAutoUpdateAt)} · Next check: {auto.nextCheckAt === null ? "off" : when(auto.nextCheckAt)}
      </p>
      <Checkbox label="Auto update when idle" data-testid="auto-toggle" checked={auto.enabled} onChange={(next) => void save(next, auto.intervalMinutes)} />{" "}
      <span>
        every{" "}
        <Select aria-label="Auto update interval" value={String(auto.intervalMinutes)} onChange={(v) => void save(auto.enabled, Number(v))} options={[15, 30, 60, 180, 720].map((m) => ({ value: String(m), label: `${m} min` }))} />
      </span>
      {last === undefined ? null : <p className="hint">Last check {when(last.at)}: {last.action}, {last.reason}</p>}
    </div>
  );
}
