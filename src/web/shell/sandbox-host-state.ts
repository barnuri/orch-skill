import type { HostRegistration } from "../../shared/types/hosts";

const BASE_DELAY_MS = 3_000;
const MAX_DELAY_MS = 60_000;
export const STEADY_POLL_MS = 30_000;

/** Badge text of a sandbox host in the switcher, or null when it answers (or is no sandbox host). */
export function sandboxBadge(host: Pick<HostRegistration, "sandbox_state" | "last_seen_at">, clock: (iso: string) => string = clockTime): string | null {
  if (host.sandbox_state === "updating") return "updating…";
  if (host.sandbox_state === "not_answering") return host.last_seen_at === undefined ? "not answering" : `not answering since ${clock(host.last_seen_at)}`;
  return null;
}

/** The calm banner of a Sandbox page while its sandbox does not answer, or null. */
export function reconnectMessage(host: Pick<HostRegistration, "sandbox_state" | "last_seen_at"> | undefined): string | null {
  if (host === undefined) return null;
  if (host.sandbox_state === "updating") return "Sandbox is updating, reconnecting…";
  if (host.sandbox_state === "not_answering") return host.last_seen_at === undefined ? "Sandbox is not answering, reconnecting…" : `Sandbox is not answering since ${clockTime(host.last_seen_at)}, reconnecting…`;
  return null;
}

/** Delay before the next reconnect try: 3 s, doubling per failed try, at most 60 s. */
export function reconnectDelay(attempt: number): number {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempt));
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
