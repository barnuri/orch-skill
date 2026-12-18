import type { ChatService } from "../chats/service";
import type { Runner } from "../chats/automation";
import type { Schedule } from "../../shared/types/schedule";
import { type InboxEntry, patchEntry } from "./inbox-store";

export type DoResult = { ok: true; message: string } | { ok: false; status: number; error: string };

/**
 * Runs a prompt reminder ("Do it for me"). Shared by the action endpoint and by auto_run.
 * run_in "new" always starts a new session; "chat" sends to the attached chat when it still exists.
 * Marks the entry done and ran only after the run succeeded. A second call answers 409.
 */
export async function runReminderPrompt(home: string, service: ChatService, run: Runner, e: InboxEntry, sched: Schedule | undefined): Promise<DoResult> {
  if (e.ran) return { ok: false, status: 409, error: "already ran" };
  const payload = sched?.payload;
  if (e.kind !== "prompt" || payload?.type !== "prompt") return { ok: false, status: 400, error: "this reminder has no prompt to run" };
  const chatId = e.chat_id;
  const inChat = payload.run_in !== "new" && chatId !== null && service.store.getChat(chatId) !== null;
  if (inChat) {
    service.sendMessage(chatId, { content: payload.prompt });
  } else {
    const args = ["start"];
    if (payload.profile) args.push("--profile", payload.profile);
    args.push(payload.prompt);
    const r = await run(args);
    if (r.code !== 0) return { ok: false, status: 400, error: (r.err.trim() || "start failed").slice(0, 300) };
  }
  patchEntry(home, e.id, (x) => { x.state = "done"; x.ran = true; });
  return { ok: true, message: inChat ? "sent to the chat" : "started a new session" };
}
