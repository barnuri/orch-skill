import type { ReminderCondition } from "../../shared/types/schedule";
import { z } from "zod";
import { apiBase } from "./hosts";
import { api } from "./client";
import type { ApiResult } from "./result";

const reminder = z.looseObject({ id: z.string(), name: z.string(), enabled: z.boolean(), next_at: z.number().nullable(), channels: z.array(z.string()), condition: z.looseObject({ type: z.string() }).optional(), last_check: z.looseObject({ at: z.number(), result: z.string(), detail: z.string() }).optional() });
const entry = z.looseObject({ id: z.string(), title: z.string(), text: z.string(), state: z.enum(["open", "done", "snoozed"]), kind: z.enum(["message", "prompt"]), fire_at: z.number(), note: z.string().nullable() });
const listSchema = z.object({ reminders: z.array(reminder) });
const inboxSchema = z.object({ entries: z.array(entry) });
const createdSchema = z.object({ id: z.string(), when: z.string() });
const actionSchema = z.looseObject({ ok: z.boolean(), message: z.string().optional() });
const channelsSchema = z.object({ base_url: z.string().nullable(), slack: z.string().nullable() });

export type ReminderRow = z.infer<typeof reminder>;
export type InboxRow = z.infer<typeof entry>;
export type RemindersList = z.infer<typeof listSchema>;
export type Inbox = z.infer<typeof inboxSchema>;
export type ChannelsInfo = z.infer<typeof channelsSchema>;

const base = (): string => `${apiBase()}/reminders`;

export const remindersApi = {
  list: (): Promise<ApiResult<RemindersList>> => api.request("GET", base(), listSchema, { quiet: true }),
  inbox: (): Promise<ApiResult<Inbox>> => api.request("GET", `${base()}/inbox`, inboxSchema, { quiet: true }),
  create: (body: { when: string; text: string; prompt?: boolean; chat_id?: string; channels?: ("push" | "slack")[]; auto_run?: boolean; condition?: ReminderCondition }): Promise<ApiResult<{ id: string; when: string }>> =>
    api.request("POST", base(), createdSchema, { body }),
  act: (id: string, action: "done" | "snooze" | "do", snooze?: string): Promise<ApiResult<{ ok: boolean; message?: string }>> =>
    api.request("POST", `${base()}/inbox/${encodeURIComponent(id)}/action`, actionSchema, { body: { action, ...(snooze === undefined ? {} : { snooze }) } }),
  channels: (): Promise<ApiResult<ChannelsInfo>> => api.request("GET", `${base()}/channels`, channelsSchema, { quiet: true }),
  setChannels: (body: { base_url?: string; slack_webhook_url?: string }): Promise<ApiResult<ChannelsInfo>> => api.request("PUT", `${base()}/channels`, channelsSchema, { body }),
};
