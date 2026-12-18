import { Body, Controller, Get, Param, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";

import { ErrorDto } from "../../../shared/dto/common";
import { ChannelsDto, ChannelsPutDto, InboxActionDto, InboxActionResultDto, InboxDto, InboxIdParamsDto, ReminderCreateDto, ReminderCreatedDto, RemindersDto } from "../../../shared/dto/reminders";
import { parseSnooze } from "../../../shared/reminder";
import { chatServiceFor } from "../../chats/service";
import { dispatchRunner } from "../../chats/automation";
import { jsonResponse } from "../../http/responses";
import { maskUrl, readChannels, writeChannels } from "../../reminders/channels/store";
import { listEntries, patchEntry, publicEntry, readEntry } from "../../reminders/inbox-store";
import { verifyToken } from "../../reminders/tokens";
import { readSchedules } from "../../schedules/schedule-reader";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

type Action = { action: "done" | "snooze" | "do"; snooze?: string; token?: string };

@Controller({ path: "/api", tags: ["reminders"] })
export class RemindersController {
  private readonly home: string;
  private readonly run: ReturnType<typeof dispatchRunner>;

  constructor(private readonly ctx: ServerContext) {
    this.home = ctx.paths.home;
    this.run = dispatchRunner(this.home);
  }

  @Get("/reminders", { summary: "List reminders", description: "Every reminder schedule with its trigger, payload and next fire." })
  @ResponseSchema(RemindersDto.schema, { description: "The reminders." })
  list(): Response {
    const reminders = readSchedules(this.home)
      .filter((s) => s.kind === "reminder")
      .map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, next_at: s.next_at, trigger: s.trigger ?? null, payload: s.payload ?? null, channels: s.channels ?? [], chat_id: s.target?.kind === "chat" ? s.target.chat_id : null }));
    return jsonResponse(200, { reminders });
  }

  @Post("/reminders", { summary: "Create a reminder", description: "Parses `when` once to a fixed time, interval or cron (Asia/Jerusalem unless `tz`), through `dispatch.ts remind`. Answers 400 for a phrase it cannot parse." })
  @Body(ReminderCreateDto.schema)
  @ResponseSchema(ReminderCreatedDto.schema, { status: 201, description: "Created." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unparseable time or bad input." })
  async create(c: ApiContext): Promise<Response> {
    const b = valid<{ when: string; text: string; prompt?: boolean; chat_id?: string; profile?: string; auto_run?: boolean; channels?: string[]; tz?: string }>(c, "json");
    const args = ["remind", b.when, b.text, "--json"];
    if (b.prompt === true) args.push("--prompt");
    if (b.chat_id) args.push("--chat", b.chat_id);
    if (b.profile) args.push("--profile", b.profile);
    if (b.auto_run === true) args.push("--auto-run");
    if (b.tz) args.push("--tz", b.tz);
    for (const ch of b.channels ?? []) args.push("--channel", ch);
    const r = await this.run(args);
    if (r.code !== 0) return jsonResponse(400, { error: (r.err.trim() || r.out.trim() || "remind failed").slice(0, 300) });
    try {
      const j = JSON.parse(r.out.trim().split("\n").pop() ?? "{}") as { id: string; when: string };
      return jsonResponse(201, { id: j.id, when: j.when });
    } catch {
      return jsonResponse(500, { error: "unreadable answer from remind" });
    }
  }

  @Get("/reminders/inbox", { summary: "The reminder inbox", description: "Every delivered reminder, newest first. Action tokens are not listed." })
  @ResponseSchema(InboxDto.schema, { description: "The entries." })
  inbox(): Response {
    return jsonResponse(200, { entries: listEntries(this.home).map(publicEntry) });
  }

  @Post("/reminders/inbox/{id}/action", {
    summary: "Done, snooze or do it for me",
    description: "With `token` (from a notification): single use, 7 days. Without it the request needs the dashboard session, which the API guard already checked. `do` runs the prompt in the attached chat, else in a new session with the default profile.",
  })
  @Param(InboxIdParamsDto.schema)
  @Body(InboxActionDto.schema)
  @ResponseSchema(InboxActionResultDto.schema, { description: "Done." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Bad action." })
  @ResponseSchema(ErrorDto.schema, { status: 403, description: "Token rejected." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such entry." })
  async action(c: ApiContext): Promise<Response> {
    const b = valid<Action>(c, "json");
    return this.perform(c.req.param("id") as string, b);
  }

  @Get("/reminders/inbox/{id}/action", { summary: "Action link (Slack)", description: "Same as POST, for a link button: `?action=done|snooze|do&token=...`. The token is required." })
  @Param(InboxIdParamsDto.schema)
  @ResponseSchema(InboxActionResultDto.schema, { description: "Done." })
  @ResponseSchema(ErrorDto.schema, { status: 403, description: "Token rejected." })
  async link(c: ApiContext): Promise<Response> {
    const q = c.req.query();
    if (!q["token"]) return jsonResponse(403, { error: "token required" });
    const action = q["action"] as Action["action"];
    return this.perform(c.req.param("id") as string, { action, token: q["token"], ...(q["snooze"] ? { snooze: q["snooze"] } : {}) });
  }

  private async perform(id: string, b: Action): Promise<Response> {
    const e = readEntry(this.home, id);
    if (e === null) return jsonResponse(404, { error: "no such entry" });
    if (!["done", "snooze", "do"].includes(b.action)) return jsonResponse(400, { error: "action: must be done, snooze or do" });
    if (b.token !== undefined && b.token !== "") {
      if (!verifyToken(e, b.token)) return jsonResponse(403, { error: "token rejected" });
      patchEntry(this.home, id, (x) => { x.token_used = true; });
    }
    if (b.action === "done") {
      patchEntry(this.home, id, (x) => { x.state = "done"; });
      await this.run(["schedule", "ack", e.schedule_id, "--done"]);
      return jsonResponse(200, { ok: true, message: "done" });
    }
    if (b.action === "snooze") {
      const dur = b.snooze ?? "10m";
      const until = parseSnooze(dur, Math.floor(Date.now() / 1000));
      if (until === null) return jsonResponse(400, { error: "snooze: use 10m, 1h or tomorrow" });
      const r = await this.run(["schedule", "ack", e.schedule_id, "--snooze", dur]);
      if (r.code !== 0) return jsonResponse(400, { error: r.err.trim().slice(0, 300) || "snooze failed" });
      patchEntry(this.home, id, (x) => { x.state = "snoozed"; x.snoozed_until = until; });
      return jsonResponse(200, { ok: true, message: `snoozed until ${new Date(until * 1000).toISOString()}` });
    }
    // do
    if (e.kind !== "prompt") return jsonResponse(400, { error: "this reminder has no prompt to run" });
    const sched = readSchedules(this.home).find((s) => s.id === e.schedule_id);
    const payload = sched?.payload;
    if (payload?.type !== "prompt") return jsonResponse(400, { error: "this reminder has no prompt to run" });
    const chatId = e.chat_id;
    if (chatId !== null && chatServiceFor(this.ctx).store.getChat(chatId) !== null) {
      chatServiceFor(this.ctx).sendMessage(chatId, { content: payload.prompt });
    } else {
      const args = ["start"];
      if (payload.profile) args.push("--profile", payload.profile);
      args.push(payload.prompt);
      const r = await this.run(args);
      if (r.code !== 0) return jsonResponse(400, { error: (r.err.trim() || "start failed").slice(0, 300) });
    }
    patchEntry(this.home, id, (x) => { x.state = "done"; x.ran = true; });
    return jsonResponse(200, { ok: true, message: chatId !== null ? "sent to the chat" : "started a new session" });
  }

  @Get("/reminders/channels", { summary: "Reminder channels", description: "Webhook URLs are masked." })
  @ResponseSchema(ChannelsDto.schema, { description: "Channels." })
  channels(): Response {
    const c = readChannels(this.home);
    return jsonResponse(200, { base_url: c.base_url ?? null, slack: c.slack?.webhook_url ? maskUrl(c.slack.webhook_url) : null });
  }

  @Put("/reminders/channels", { summary: "Change reminder channels", description: "Stored in `reminders/channels.json` (0600). Answers 400 for a non-https webhook." })
  @Body(ChannelsPutDto.schema)
  @ResponseSchema(ChannelsDto.schema, { description: "Channels." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Bad URL." })
  setChannels(c: ApiContext): Response {
    const b = valid<{ base_url?: string; slack_webhook_url?: string }>(c, "json");
    const cur = readChannels(this.home);
    if (b.base_url !== undefined) {
      if (b.base_url === "") delete cur.base_url;
      else if (!/^https?:\/\//.test(b.base_url)) return jsonResponse(400, { error: "base_url: must start with http:// or https://" });
      else cur.base_url = b.base_url;
    }
    if (b.slack_webhook_url !== undefined) {
      if (b.slack_webhook_url === "") delete cur.slack;
      else if (!b.slack_webhook_url.startsWith("https://")) return jsonResponse(400, { error: "slack_webhook_url: must be https" });
      else cur.slack = { webhook_url: b.slack_webhook_url };
    }
    writeChannels(this.home, cur);
    return jsonResponse(200, { base_url: cur.base_url ?? null, slack: cur.slack?.webhook_url ? maskUrl(cur.slack.webhook_url) : null });
  }
}
