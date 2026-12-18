import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

const duration = z.string().regex(/^\d+[smhdw]$/, "duration like 30s, 5m, 12h, 3d, 2w");
export const ReminderConditionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("age"), file: z.string().min(1).max(500), path: z.string().min(1).max(300), older_than: duration }),
  z.object({ type: z.literal("command"), cmd: z.string().min(1).max(2000), cwd: z.string().max(500).optional(), timeout: duration.optional() }),
]);

@ZodObject({ description: "A new reminder. `when` is parsed once to a fixed time (or an interval or cron)." })
export class ReminderCreateDto extends ZodDto {
  @ZodField(z.string().min(1).max(200), { description: "English or Hebrew phrase: `tomorrow 9am`, `in 2 hours`, `every 7 days`, `on 2026-12-25 10:00`." })
  when!: string;

  @ZodField(z.string().min(1).max(4000), { description: "The message, or the prompt when `prompt` is true." })
  text!: string;

  @ZodField(z.boolean().optional(), { description: "True when `text` is a prompt to run instead of a fixed message." })
  prompt?: boolean;

  @ZodField(z.string().max(200).optional(), { description: "Attach the reminder to this chat." })
  chat_id?: string;

  @ZodField(z.string().max(200).optional(), { description: "Profile for a prompt that runs in a new session." })
  profile?: string;

  @ZodField(z.boolean().optional(), { description: "Run the prompt when the reminder fires, without waiting for Do it for me." })
  auto_run?: boolean;

  @ZodField(z.array(z.enum(["push", "slack"])).max(5).optional(), { description: "Extra channels. The inbox always receives." })
  channels?: ("push" | "slack")[];

  @ZodField(z.string().max(60).optional(), { description: "IANA time zone. Default Asia/Jerusalem." })
  tz?: string;

  @ZodField(ReminderConditionSchema.optional(), { description: "Optional gate checked at each fire, no LLM. `age`: fire only when the newest date at a JSON path is older than a duration (missing data fires). `command`: fire only on exit 0 (timeout or error does not fire)." })
  condition?: z.infer<typeof ReminderConditionSchema>;
}

@ZodObject({ description: "A created reminder." })
export class ReminderCreatedDto extends ZodDto {
  @ZodField(z.string(), { description: "Schedule id." })
  id!: string;

  @ZodField(z.string(), { description: "The resolved time, for the person to confirm." })
  when!: string;
}

@ZodObject({ description: "One reminder." })
export class ReminderDto extends ZodDto {
  @ZodField(z.string(), { description: "Schedule id." })
  id!: string;

  @ZodField(z.string(), { description: "Name." })
  name!: string;

  @ZodField(z.boolean(), { description: "False once a one-shot has fired." })
  enabled!: boolean;

  @ZodField(z.number().nullable(), { description: "Epoch seconds of the next fire." })
  next_at!: number | null;

  @ZodField(z.any(), { description: "{type:at|every|cron,...}." })
  trigger!: unknown;

  @ZodField(z.any(), { description: "{type:message|prompt,...}." })
  payload!: unknown;

  @ZodField(z.array(z.string()), { description: "Extra channels." })
  channels!: string[];

  @ZodField(z.string().nullable(), { description: "Attached chat id." })
  chat_id!: string | null;

  @ZodField(z.any(), { description: "The condition, or absent." })
  condition?: unknown;

  @ZodField(z.any(), { description: "{at,result:fired|skipped|error,detail} of the last condition check, or absent." })
  last_check?: unknown;
}

@ZodObject({ description: "Every reminder." })
export class RemindersDto extends ZodDto {
  @ZodField([ReminderDto], { description: "The reminders." })
  reminders!: ReminderDto[];
}

@ZodObject({ description: "One inbox entry. The action token is never listed." })
export class InboxEntryDto extends ZodDto {
  @ZodField(z.string(), { description: "<schedule id>@<fire time>." })
  id!: string;

  @ZodField(z.string(), { description: "Schedule id." })
  schedule_id!: string;

  @ZodField(z.number(), { description: "Epoch seconds the fire was due." })
  fire_at!: number;

  @ZodField(z.string(), { description: "Reminder name." })
  title!: string;

  @ZodField(z.string(), { description: "Message or prompt." })
  text!: string;

  @ZodField(z.enum(["open", "done", "snoozed"]), { description: "State." })
  state!: "open" | "done" | "snoozed";

  @ZodField(z.enum(["message", "prompt"]), { description: "Payload kind. A prompt entry offers Do it for me." })
  kind!: "message" | "prompt";

  @ZodField(z.string().nullable(), { description: "Attached chat id, null when none or gone." })
  chat_id!: string | null;

  @ZodField(z.string().nullable(), { description: "Delivery note, e.g. `chat gone`." })
  note!: string | null;

  @ZodField(z.boolean(), { description: "True once Do it for me ran." })
  ran!: boolean;
}

@ZodObject({ description: "The reminder inbox, newest first." })
export class InboxDto extends ZodDto {
  @ZodField([InboxEntryDto], { description: "Entries." })
  entries!: InboxEntryDto[];
}

@ZodObject({ description: "Which entry." })
export class InboxIdParamsDto extends ZodDto {
  @ZodField(z.string().min(1).max(300), { description: "Inbox entry id." })
  id!: string;
}

@ZodObject({ description: "An action on an inbox entry." })
export class InboxActionDto extends ZodDto {
  @ZodField(z.enum(["done", "snooze", "do"]), { description: "done, snooze or do (run the prompt)." })
  action!: "done" | "snooze" | "do";

  @ZodField(z.string().max(20).optional(), { description: "For snooze: 10m, 1h, tomorrow. Default 10m." })
  snooze?: string;

  @ZodField(z.string().max(200).optional(), { description: "The single-use token of the notification. Without it the request needs the dashboard session." })
  token?: string;
}

@ZodObject({ description: "Result of an action." })
export class InboxActionResultDto extends ZodDto {
  @ZodField(z.boolean(), { description: "Done." })
  ok!: boolean;

  @ZodField(z.string().optional(), { description: "What happened." })
  message?: string;
}

@ZodObject({ description: "Reminder channels. Webhook URLs are masked." })
export class ChannelsDto extends ZodDto {
  @ZodField(z.string().nullable(), { description: "Base URL of action links (LAN or Tailscale address)." })
  base_url!: string | null;

  @ZodField(z.string().nullable(), { description: "Slack webhook, masked." })
  slack!: string | null;
}

@ZodObject({ description: "Change channels. Omitted fields stay; an empty string clears." })
export class ChannelsPutDto extends ZodDto {
  @ZodField(z.string().max(300).optional(), { description: "Base URL of action links." })
  base_url?: string;

  @ZodField(z.string().max(500).optional(), { description: "Slack incoming-webhook URL (https)." })
  slack_webhook_url?: string;
}
