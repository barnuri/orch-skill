import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatService } from "../chats/service";
import type { Runner } from "../chats/automation";
import type { Schedule } from "../../shared/types/schedule";
import { type InboxEntry, patchEntry, readEntry } from "./inbox-store";
import { reminderText } from "./deliver";

export type DoResult = { ok: true; message: string } | { ok: false; status: number; error: string };

/**
 * Runs a prompt reminder ("Do it for me"). Shared by the action endpoint and by auto_run.
 * run_in "new" always starts a new session; "chat" sends to the attached chat when it still exists.
 * Marks the entry done and ran only after the run succeeded. A second call answers 409.
 */
export async function runReminderPrompt(home: string, service: ChatService, run: Runner, e: InboxEntry, sched: Schedule | undefined): Promise<DoResult> {
  const current = readEntry(home, e.id);
  if (!current || current.ran || current.state !== "open") { return { ok: false, status: 409, error: "reminder is no longer open" }; }
  const payload = sched?.payload;
  if (!sched || current.kind !== "prompt" || payload?.type !== "prompt") { return { ok: false, status: 400, error: "this reminder has no prompt to run" }; }
  const prompt = reminderText(sched);
  const chatId = current.chat_id;
  const inChat = payload.run_in !== "new" && chatId !== null && service.store.getChat(chatId) !== null;
  const claim = join(home, "reminders", "inbox", `${e.id}.run`);
  try {
    writeFileSync(claim, "", { flag: "wx" });
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "EEXIST") { return { ok: false, status: 409, error: "already running or ran" }; }
    throw err;
  }
  try {
    if (inChat) {
      service.submit(chatId, { content: prompt });
    } else {
      const args = ["start"];
      if (payload.profile) { args.push("--profile", payload.profile); }
      args.push(prompt);
      const r = await run(args);
      if (r.code !== 0) { throw new Error(r.err.trim() || "start failed"); }
    }
  } catch (err) {
    unlinkSync(claim);
    return { ok: false, status: 400, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
  }
  patchEntry(home, e.id, (x) => { x.state = "done"; x.ran = true; });
  return { ok: true, message: inChat ? "sent to the chat" : "started a new session" };
}
