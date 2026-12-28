import { redactSecrets } from "../../shared/push";
import type { PushCategory } from "../../shared/push";
import type { Schedule } from "../../shared/types/schedule";
import type { NotifyInput } from "../push/hub";
import { readChannels } from "./channels/store";
import { sendSlack, type Fetcher } from "./channels/slack";
import { type InboxEntry, patchEntry, writeEntry } from "./inbox-store";
import { newToken } from "./tokens";

export interface DeliverDeps {
  notify?: (category: PushCategory, input: NotifyInput) => void | Promise<unknown>;
  /** True when the chat still exists. Without it the chat step is left to the API process (see bridge). */
  chatExists?: (chatId: string) => boolean;
  postToChat?: (chatId: string, text: string) => void;
  fetcher?: Fetcher;
  now?: () => number;
  manual?: boolean;
}

export const entryId = (scheduleId: string, fireAt: number): string => `${scheduleId}@${fireAt}`;

export function reminderText(s: Schedule): string {
  const p = s.payload;
  return p?.type === "message" ? p.text : p?.type === "prompt" ? s.prompt ?? p.prompt : s.name;
}

/**
 * Delivers one fire. The inbox always receives it. The attached chat gets it when it exists (otherwise the entry notes
 * "chat gone"). Then the extra channels: "push" and "slack". Channel errors never stop the other channels.
 * Returns the inbox entry. The raw action token is only returned here and goes into the notification, never to disk.
 */
export async function deliverReminder(home: string, s: Schedule, fireAt: number, deps: DeliverDeps = {}): Promise<{ entry: InboxEntry; token: string }> {
  const nowS = Math.floor((deps.now ?? Date.now)() / 1000);
  const { token, fields } = newToken(nowS);
  const text = redactSecrets(reminderText(s));
  const id = entryId(s.id, fireAt);
  const prompt = s.payload?.type === "prompt";
  const chatId = s.target?.kind === "chat" ? s.target.chat_id : null;
  const entry: InboxEntry = {
    id: deps.manual ? `${id}-manual-${crypto.randomUUID()}` : id, schedule_id: s.id, fire_at: fireAt, created_at: new Date(nowS * 1000).toISOString(), title: s.name, text,
    state: "open", kind: prompt ? "prompt" : "message", chat_id: chatId, note: null, snoozed_until: null, ran: false, ...fields,
  };
  if (chatId !== null && deps.chatExists !== undefined && deps.postToChat !== undefined) {
    if (deps.chatExists(chatId)) {
      try {
        deps.postToChat(chatId, `Reminder: ${text}`);
        entry.chat_posted = true;
      } catch {
        entry.note = "chat post failed";
      }
    } else {
      entry.note = "chat gone";
      entry.chat_id = null;
    }
  }
  writeEntry(home, entry);
  const channels = s.channels ?? [];
  const cfg = readChannels(home);
  const base = (cfg.base_url ?? "").replace(/\/+$/, "");
  const url = (action: string): string => `${base}/api/reminders/inbox/${encodeURIComponent(entry.id)}/action?action=${action}&token=${token}`;
  if (channels.includes("push") || channels.length === 0) {
    const actions = [{ action: "done", title: "Done" }, { action: "snooze", title: "Snooze" }, ...(prompt ? [{ action: "do", title: "Do it for me" }] : [])];
    try {
      await deps.notify?.("reminder", { title: s.name, body: text, tag: `reminder:${s.id}`, url: "/#/reminders", actions, extra: { reminder: { id: entry.id, token } } });
    } catch {
      // push failures never block the inbox
    }
  }
  if (channels.includes("slack") && cfg.slack?.webhook_url) {
    const links = base === "" ? [] : [{ title: "Done", url: url("done") }, { title: "Snooze 1h", url: url("snooze") }, ...(prompt ? [{ title: "Do it for me", url: url("do") }] : [])];
    const r = await sendSlack(cfg.slack.webhook_url, { title: s.name, text, links }, deps.fetcher);
    if (!r.ok) patchEntry(home, entry.id, (e) => { e.note = [e.note, r.error].filter(Boolean).join("; "); });
  }
  return { entry, token };
}
