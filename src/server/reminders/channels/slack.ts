import { redactSecrets } from "../../../shared/push";

export interface SlackMessage {
  title: string;
  text: string;
  links: { title: string; url: string }[];
}

export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

/** POSTs to an incoming webhook. The URL is never logged: errors carry the status only. */
export async function sendSlack(webhookUrl: string, msg: SlackMessage, fetcher: Fetcher = fetch as unknown as Fetcher): Promise<{ ok: boolean; error?: string }> {
  const links = msg.links.map((l) => `<${l.url}|${l.title}>`).join("  ·  ");
  const body = {
    text: redactSecrets(`${msg.title}: ${msg.text}`),
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: redactSecrets(`*${msg.title}*\n${msg.text}`) } },
      ...(links === "" ? [] : [{ type: "context", elements: [{ type: "mrkdwn", text: links }] }]),
    ],
  };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const r = await fetcher(webhookUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
    return r.ok ? { ok: true } : { ok: false, error: `slack answered ${r.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.name === "AbortError" ? "slack timed out" : "slack request failed" };
  } finally {
    clearTimeout(timer);
  }
}
