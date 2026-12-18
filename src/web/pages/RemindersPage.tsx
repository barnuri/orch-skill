import "./pages-b.css";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { remindersApi, type ChannelsInfo, type Inbox, type RemindersList } from "../api/reminders";
import { describeFailure } from "../api/result";
import { POLL_MS } from "../lib/constants";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHead } from "../components/PageHead";
import { useToast } from "../components/Toast";

const KEY = ["reminders"] as const;
const when = (epoch: number | null): string => (epoch === null ? "no next fire" : new Date(epoch * 1000).toLocaleString());

export function RemindersPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: [...KEY, "list"],
    queryFn: async (): Promise<RemindersList> => {
      const r = await remindersApi.list();
      if (r.kind !== "ok") throw new Error(describeFailure(r, "Reminders could not be loaded"));
      return r.body;
    },
    refetchInterval: POLL_MS,
  });
  const inbox = useQuery({
    queryKey: [...KEY, "inbox"],
    queryFn: async (): Promise<Inbox> => {
      const r = await remindersApi.inbox();
      if (r.kind !== "ok") throw new Error(describeFailure(r, "The inbox could not be loaded"));
      return r.body;
    },
    refetchInterval: POLL_MS,
  });
  const channels = useQuery({
    queryKey: [...KEY, "channels"],
    queryFn: async (): Promise<ChannelsInfo> => {
      const r = await remindersApi.channels();
      if (r.kind !== "ok") throw new Error(describeFailure(r, "Channels could not be loaded"));
      return r.body;
    },
  });
  const [whenText, setWhenText] = useState("");
  const [text, setText] = useState("");
  const [isPrompt, setIsPrompt] = useState(false);
  const [slackOn, setSlackOn] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [slackUrl, setSlackUrl] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const refresh = (): Promise<void> => qc.invalidateQueries({ queryKey: KEY });

  const create = async (): Promise<void> => {
    const r = await remindersApi.create({ when: whenText, text, ...(isPrompt ? { prompt: true } : {}), channels: slackOn ? ["push", "slack"] : ["push"] });
    if (r.kind !== "ok") {
      toast("error", describeFailure(r, "Could not create the reminder"));
      setPreview(null);
      return;
    }
    setPreview(r.body.when);
    setWhenText("");
    setText("");
    await refresh();
  };
  const act = async (id: string, action: "done" | "snooze" | "do", snooze?: string): Promise<void> => {
    const r = await remindersApi.act(id, action, snooze);
    if (r.kind !== "ok") toast("error", describeFailure(r, "The action failed"));
    await refresh();
  };
  const saveChannels = async (): Promise<void> => {
    const r = await remindersApi.setChannels({ ...(slackUrl === "" ? {} : { slack_webhook_url: slackUrl }), ...(baseUrl === "" ? {} : { base_url: baseUrl }) });
    if (r.kind !== "ok") toast("error", describeFailure(r, "Could not save the channels"));
    setSlackUrl("");
    setBaseUrl("");
    await refresh();
  };

  const entries = inbox.data?.entries ?? [];
  const reminders = list.data?.reminders ?? [];
  return (
    <section className="page reminders-page">
      <PageHead title="Reminders" subtitle="Fires at a fixed time, every interval or on a cron. Always lands in the inbox." />
      <form className="reminder-form" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <input aria-label="When" placeholder="tomorrow 9am, in 2 hours, every 7 days" value={whenText} onChange={(e) => setWhenText(e.target.value)} />
        <input aria-label="Text" placeholder="What to remind" value={text} onChange={(e) => setText(e.target.value)} />
        <label><input type="checkbox" checked={isPrompt} onChange={(e) => setIsPrompt(e.target.checked)} /> Text is a prompt</label>
        <label><input type="checkbox" checked={slackOn} onChange={(e) => setSlackOn(e.target.checked)} /> Slack</label>
        <Button variant="primary" type="submit" disabled={whenText.trim() === "" || text.trim() === ""}>Add reminder</Button>
        {preview !== null ? <p className="sub">Set for {preview}</p> : null}
      </form>

      <h2>Inbox</h2>
      {entries.length === 0 ? <EmptyState title="Inbox is empty">Fired reminders show up here.</EmptyState> : (
        <ul className="reminder-inbox">
          {entries.map((e) => (
            <li key={e.id} data-state={e.state}>
              <strong>{e.title}</strong> <span className="sub">{when(e.fire_at)} · {e.state}{e.note !== null ? ` · ${e.note}` : ""}</span>
              <p>{e.text}</p>
              {e.state !== "done" ? (
                <span className="reminder-actions">
                  <Button onClick={() => void act(e.id, "done")}>Done</Button>
                  <Button onClick={() => void act(e.id, "snooze", "10m")}>Snooze 10m</Button>
                  <Button onClick={() => void act(e.id, "snooze", "1h")}>Snooze 1h</Button>
                  <Button onClick={() => void act(e.id, "snooze", "tomorrow")}>Snooze until tomorrow</Button>
                  {e.kind === "prompt" ? <Button variant="primary" onClick={() => void act(e.id, "do")}>Do it for me</Button> : null}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <h2>Scheduled</h2>
      {reminders.length === 0 ? <EmptyState title="No reminders">Add one above, or tell an agent: remind me ...</EmptyState> : (
        <ul className="reminder-list">
          {reminders.map((r) => (
            <li key={r.id}><strong>{r.name}</strong> <span className="sub">{r.enabled ? `next ${when(r.next_at)}` : "done"}{r.channels.length > 0 ? ` · ${r.channels.join(", ")}` : ""}</span>{r.condition !== undefined ? <span className="sub"> · if {describeCondition(r.condition)}{r.last_check !== undefined ? ` · last check ${r.last_check.result} (${r.last_check.detail}) ${when(r.last_check.at)}` : " · not checked yet"}</span> : null}</li>
          ))}
        </ul>
      )}

      <h2>Channels</h2>
      <p className="sub">Slack: {channels.data?.slack ?? "not set"} · Action links base: {channels.data?.base_url ?? "not set"} (LAN or Tailscale only)</p>
      <div className="reminder-form">
        <input aria-label="Slack webhook" type="password" placeholder="Slack incoming webhook URL" value={slackUrl} onChange={(e) => setSlackUrl(e.target.value)} />
        <input aria-label="Base URL" placeholder="http://my-host:6724" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        <Button onClick={() => void saveChannels()} disabled={slackUrl === "" && baseUrl === ""}>Save channels</Button>
      </div>
    </section>
  );
}

function describeCondition(c: Record<string, unknown>): string {
  return c["type"] === "age" ? `${String(c["path"])} older than ${String(c["older_than"])}` : `command succeeds: ${String(c["cmd"])}`;
}
