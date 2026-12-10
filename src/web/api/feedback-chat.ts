import { z } from "zod";
import { apiBase } from "./hosts";
import { api } from "./client";
import type { ApiResult } from "./result";

/** The chat's `/feedback` calls. The shapes are read here, not validated: the server owns them. */
const anyBody = z.any();

export const feedbackChatApi = {
  add: (text: string, chatId: string): Promise<ApiResult<{ item: { id: string } }>> =>
    api.request("POST", `${apiBase()}/feedback`, anyBody as z.ZodType<{ item: { id: string } }>, { body: { text, source: "chat", chat_id: chatId } }),
  list: (): Promise<ApiResult<{ items: { id: string; status: string; text: string }[] }>> =>
    api.request("GET", `${apiBase()}/feedback`, anyBody as z.ZodType<{ items: { id: string; status: string; text: string }[] }>, { quiet: true }),
  work: (): Promise<ApiResult<{ run_id: string | null; items: string[] }>> =>
    api.request("POST", `${apiBase()}/feedback/work`, anyBody as z.ZodType<{ run_id: string | null; items: string[] }>, { body: {} }),
};
