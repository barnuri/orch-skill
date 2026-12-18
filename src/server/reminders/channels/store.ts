import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface ChannelsFile {
  /** Where action links point (LAN or Tailscale address of the dashboard). */
  base_url?: string;
  slack?: { webhook_url: string };
}

const file = (home: string): string => join(home, "reminders", "channels.json");

export function readChannels(home: string): ChannelsFile {
  try {
    return JSON.parse(readFileSync(file(home), "utf8")) as ChannelsFile;
  } catch {
    return {};
  }
}

/** Mode 0600: a webhook URL is a bearer secret. */
export function writeChannels(home: string, c: ChannelsFile): void {
  const f = file(home);
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, f);
  chmodSync(f, 0o600);
}

/** A URL shown back to the user: host only, never the secret path. */
export function maskUrl(url: string): string {
  try {
    return `${new URL(url).origin}/…`;
  } catch {
    return "…";
  }
}
